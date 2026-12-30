package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.PurchaseBook.Entry;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.reimbursement.MaterialPolicy.MAX_CENTS;

@Service @Profile("local")
class PurchaseService {
    private final PurchaseBook book;
    private final JdbcTemplate db;
    private final OfficeStore store;
    private final BudgetService budgets;
    private final PurchaseSettlement settlement;
    private final ApprovalRouting routing;
    private final ObjectMapper mapper;
    private final PurchaseFiles files;
    PurchaseService(PurchaseBook book,PurchaseFiles files,BudgetService budgets,ApprovalRouting routing,
                    ObjectMapper mapper,PurchaseSettlement settlement) {
        this.book=book; db=book.db; store=book.store; this.files=files; this.budgets=budgets;
        this.routing=routing; this.mapper=mapper; this.settlement=settlement;
    }
    record Apply(String request,String title,String reason,String supplier,long amount,Long hall,Budgets.Choice budget) {
        static Apply parse(Map<String,Object> body) {
            var f=new Fields(body).only("requestId","title","reason","supplier","amountCents","hallId",
                "budgetYear","budgetVersion","projectCode");
            var choice=Budgets.Choice.parse(body);
            if(choice==null) throw invalid("请选择已发布的项目经费");
            return new Apply(AnnouncementRules.requestId(f),f.text("title",100),f.text("reason",500),f.text("supplier",120),
                Budgets.number(f,"amountCents",1,MAX_CENTS),body.containsKey("hallId")?f.id("hallId"):null,choice);
        }
    }
    long create(Account actor,Map<String,Object> body) {
        if(!PurchaseBook.applicant(actor)) throw forbidden();
        var form=Apply.parse(body);
        var hash=OfficeStore.digest(mapper.writeValueAsBytes(form));
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,actor.id());
        var found=db.query("SELECT id,request_hash FROM campus_purchase WHERE school_id=1 AND owner_id=? AND request_id=?",
            (r,n)->{
                if(!Arrays.equals(hash,r.getBytes(2))) throw conflict("请求号已用于其他采购申请");
                return r.getLong(1);
            },actor.id(),form.request);
        if(!found.isEmpty()) return found.getFirst();
        if(form.hall!=null && book.receivers(form.hall,actor.id()).isEmpty())
            throw conflict("该食堂没有其他在岗负责人，请先配置独立验收人员");
        var route=routing.purchase(actor);
        var hold=budgets.reservePurchase(actor,form.amount,form.budget);
        String no="CG-"+UUID.randomUUID().toString().replace("-","").substring(0,12).toUpperCase(Locale.ROOT);
        db.update("""
            INSERT INTO campus_purchase(school_id,purchase_no,owner_id,unit_id,hall_id,head_id,finance_id,
              request_id,request_hash,title,supplier,reason,amount_cents,held_cents,budget_year,budget_version,
              project_code,warning,version_no,state)
            VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,'pending')
            """,no,actor.id(),actor.unitId(),form.hall,route.getFirst().id(),route.get(1).id(),form.request,hash,form.title,
            form.supplier,form.reason,form.amount,form.amount,form.budget.year(),form.budget.version(),form.budget.projectCode(),hold.warning());
        long id=store.insertedId();
        budgets.purchaseEntry(actor,id,"hold",form.amount,hold.available());
        book.event(actor,id,"提交申请并预占预算",form.reason,null);
        return id;
    }

    private void state(long id,String value) {
        db.update("UPDATE campus_purchase SET state=? WHERE school_id=1 AND id=?",value,id);
    }
    private static void only(Fields f) { f.only("action","version","note"); }
    void act(Account actor,long id,Map<String,Object> body) {
        var order=book.get(actor,id,true);
        var row=order.row();
        var f=new Fields(body);
        String action=f.text("action",16),note=f.text("note",500);
        if(row.version()!=f.id("version")) throw conflict("采购已更新，请刷新后再操作");
        if(!order.actions(actor).contains(action)) throw forbidden();
        Long upload=null;
        String label;
        switch(action) {
            case "approve" -> { only(f); state(id,"contract"); label="事前审批通过"; }
            case "reject","cancel","close" -> {
                only(f);
                if(row.heldCents()>0) budgets.movePurchase(actor,id,order.choice(),row.heldCents(),null,false,row.warning());
                if(action.equals("reject")) { state(id,"rejected"); label="审批退回并释放预占"; }
                else if(action.equals("cancel")) {
                    db.update("UPDATE campus_purchase_batch SET status='returned' WHERE school_id=1 AND purchase_id=? AND status='pending'",id);
                    state(id,"cancelled"); label="撤销并释放预占";
                } else { state(id,"closed"); label="结清并释放采购余款"; }
            }
            case "contract" -> {
                f.only("version","action","note","uploadId");
                upload=f.id("uploadId");
                var source=files.bind(actor,upload,"contract");
                db.update("UPDATE campus_purchase SET state='review',contract_id=?,contract_preview=? WHERE school_id=1 AND id=?",
                    upload,source.task(),id);
                label="提交合同审核";
            }
            case "pass" -> {
                only(f);
                files.inspect(order.preview(),row.supplier(),row.amountCents(),null,true).confirm();
                state(id,"active"); label="财务复核合同通过";
            }
            case "return" -> { only(f); state(id,"contract"); label="退回合同"; }
            case "deliver" -> {
                f.only("version","action","note","batchNo","items","amountCents","date","uploadId");
                String batch=f.text("batchNo",40),items=f.text("items",300);
                var day=Schedule.day(f.text("date",10));
                if(day.isAfter(AnnouncementRules.today())) throw invalid("到货日期不能晚于今天");
                if(row.hallId()!=null && book.receivers(row.hallId(),actor.id()).isEmpty()) throw conflict("食堂缺少独立验收负责人");
                long amount=Budgets.number(f,"amountCents",1,MAX_CENTS);
                long ceiling=files.inspect(order.preview(),row.supplier(),row.amountCents(),null,true).limit(row.amountCents());
                if(amount>ceiling-row.acceptedCents()-order.pending()) throw conflict("到货合计超过采购批准额或合同金额");
                upload=f.id("uploadId");
                var source=files.bind(actor,upload,"receipt");
                files.noPriorClaim(source.hash(),null);
                var key=batchKey(row.supplier(),batch);
                if(store.count("SELECT COUNT(*) FROM campus_purchase_batch WHERE school_id=1 AND (active_key=? OR active_receipt=?)",
                        key,source.hash())>0) throw conflict("该供应商批号或签收原件已登记");
                db.update("""
                    INSERT INTO campus_purchase_batch(school_id,purchase_id,batch_no,batch_key,service_day,items,
                      amount_cents,receipt_id,receipt_hash,receipt_preview) VALUES(1,?,?,?,?,?,?,?,?,?)
                    """,id,batch,key,day,items,amount,upload,source.hash(),source.task());
                label="登记到货 "+batch;
            }
            case "accept","refuse" -> {
                f.only("version","action","note","batchId");
                boolean accepted=action.equals("accept");
                long batch=f.id("batchId");
                if(accepted) db.query("""
                    SELECT receipt_preview,amount_cents FROM campus_purchase_batch
                    WHERE school_id=1 AND purchase_id=? AND id=? AND status='pending'
                    """,(r,n)->files.receipt(r.getLong(1),row.supplier(),r.getLong(2)),id,batch)
                    .stream().findFirst().orElseThrow(()->conflict("批次已更新")).confirm();
                if(db.update("""
                    UPDATE campus_purchase_batch SET status=?
                    WHERE school_id=1 AND purchase_id=? AND id=? AND status='pending'
                    """,accepted?"accepted":"returned",id,batch)!=1) throw conflict("该批次不可重复验收");
                label=(accepted?"验收通过 ":"验收退回 ")+db.queryForObject(
                    "SELECT batch_no FROM campus_purchase_batch WHERE school_id=1 AND id=?",String.class,batch);
            }
            case "invoice" -> {
                f.only("version","action","note","invoiceNo","amountCents","uploadId","batchIds");
                upload=f.id("uploadId");
                String number=f.text("invoiceNo",20);
                if(!number.matches("[0-9]{8}|[0-9]{20}")) throw invalid("请填写 8 位或 20 位发票号码");
                var ids=f.list("batchIds",6).stream().map(Fields::positive).toList();
                long amount=Budgets.number(f,"amountCents",1,MAX_CENTS);
                if(new HashSet<>(ids).size()!=ids.size()) throw invalid("请勿重复选择批次");
                long total=0;
                for(long batch:ids) total+=store.count("""
                    SELECT COALESCE(SUM(amount_cents),0) FROM campus_purchase_batch
                    WHERE school_id=1 AND id=? AND purchase_id=? AND status='accepted' AND invoice_id IS NULL
                    """,batch,id);
                if(total!=amount || amount>row.heldCents()) throw conflict("所选可用验收批次金额之和必须等于发票金额");
                settlement.check(amount,ids.size());
                var source=files.bind(actor,upload,"invoice");
                files.noPriorClaim(source.hash(),number);
                if(store.count("""
                    SELECT COUNT(*) FROM campus_purchase_invoice WHERE school_id=1 AND (active_no=? OR active_hash=?)
                    """,number,source.hash())>0) throw conflict("发票号码或原件已登记，请核对原单");
                db.update("""
                    INSERT INTO campus_purchase_invoice(school_id,purchase_id,invoice_no,amount_cents,upload_id,file_hash,preview_id)
                    VALUES(1,?,?,?,?,?,?)
                    """,id,number,amount,upload,source.hash(),source.task());
                long invoice=store.insertedId();
                for(long batch:ids) if(db.update("""
                    UPDATE campus_purchase_batch SET invoice_id=? WHERE school_id=1 AND id=?
                      AND purchase_id=? AND status='accepted' AND invoice_id IS NULL
                    """,invoice,batch,id)!=1) throw conflict("批次已对账或尚未验收");
                label="发票登记 "+number;
            }
            case "verify","deny" -> {
                f.only("version","action","note","invoiceId");
                long bill=f.id("invoiceId");
                boolean verify=action.equals("verify");
                var number=db.query("""
                    SELECT invoice_no,amount_cents,preview_id,file_hash FROM campus_purchase_invoice
                    WHERE school_id=1 AND purchase_id=? AND id=? AND state='pending' FOR UPDATE
                    """,(r,n)->{
                        if(verify) {
                            files.inspect(r.getLong(3),row.supplier(),r.getLong(2),r.getString(1),true).confirm();
                            files.noPriorClaim(r.getBytes(4),r.getString(1));
                        }
                        return r.getString(1);
                    },id,bill).stream().findFirst().orElseThrow(()->conflict("发票已处理或不属于该采购"));
                db.update("UPDATE campus_purchase_invoice SET state=? WHERE school_id=1 AND id=?",verify?"verified":"returned",bill);
                if(!verify) db.update("UPDATE campus_purchase_batch SET invoice_id=NULL WHERE school_id=1 AND purchase_id=? AND invoice_id=?",id,bill);
                label=(verify?"对账通过 ":"对账退回 ")+number;
            }
            case "claim" -> label=settlement.post(actor,order,f,note);
            default -> throw invalid("采购操作无效");
        }
        book.event(actor,id,label,note,upload);
    }
    static byte[] batchKey(String supplier,String batch) {
        String normalized=PurchaseFiles.normalized(supplier)+"\n"+PurchaseFiles.normalized(batch);
        return OfficeStore.digest(normalized.getBytes(StandardCharsets.UTF_8));
    }
}
