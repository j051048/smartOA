package cn.campus.office.platform;

import java.util.*;
import org.springframework.stereotype.Service;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.PurchaseBook.Entry;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.reimbursement.MaterialPolicy.MAX_CENTS;

/** All mutations run under the owning purchase row lock. Amounts are integer fen. */
@Service @Profile("local")
class PurchaseMatching {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final PurchaseFiles files;
    private final PurchaseSettlement settlement;
    PurchaseMatching(OfficeStore store,PurchaseFiles files,PurchaseSettlement settlement) {
        this.store=store; db=store.db; this.files=files; this.settlement=settlement;
    }
    record Allocation(long batchId,long amountCents) {}
    record Share(long invoiceId,long batchId,String state,long applied,long remaining) {}
    record Paper(long upload,long preview,String no,byte[] hash) {}
    record Credit(long id,String invoiceNo,long amountCents,String state,List<Allocation> allocations,
                  PurchaseFiles.File file,PurchaseFiles.Review review,boolean canVerify,String replacementNo,
                  PurchaseFiles.File replacementFile,PurchaseFiles.Review replacementReview,String note,String opinion,
                  String createdAt) {}
    record CreditRow(long id,long invoice,long amount,String state,String note,String opinion,String at,Paper red,Paper replacement) {}

    List<Share> shares(long purchase) {
        return db.query("""
            SELECT invoice_id,batch_id,state,applied_cents,remaining_cents FROM campus_purchase_share
            WHERE school_id=1 AND purchase_id=? ORDER BY invoice_id,batch_id
            """,(r,n)->new Share(r.getLong(1),r.getLong(2),r.getString(3),r.getLong(4),r.getLong(5)),purchase);
    }
    static long available(long total,List<Share> links) {
        return total-links.stream().filter(s->!s.state.equals("returned")).mapToLong(Share::applied).sum();
    }
    static String number(Fields f,String key) {
        String value=f.text(key,20);
        if(!value.matches("[0-9]{8}|[0-9]{20}")) throw invalid("请填写 8 位或 20 位发票号码");
        return value;
    }
    @SuppressWarnings("unchecked")
    static List<Allocation> parse(Fields f,Map<Long,Long> limits,long amount) {
        boolean split=f.data().containsKey("allocations");
        if(split==f.data().containsKey("batchIds")) throw invalid("请选择一种批次分摊方式");
        var result=new ArrayList<Allocation>();
        var seen=new HashSet<Long>();
        for(Object obj:f.list(split?"allocations":"batchIds",6)) {
            long batch,cents;
            if(split) {
                if(!(obj instanceof Map<?,?> map)) throw invalid("请核对批次分摊");
                var line=new Fields((Map<String,Object>)map).only("batchId","amountCents");
                batch=line.id("batchId");
                cents=Budgets.number(line,"amountCents",1,MAX_CENTS);
            } else {
                batch=Fields.positive(obj);
                cents=limits.getOrDefault(batch,0L);
            }
            if(!seen.add(batch)) throw invalid("请勿重复选择批次");
            if(cents<1 || cents>limits.getOrDefault(batch,0L)) throw conflict("批次不可用或分摊金额超过剩余额度");
            result.add(new Allocation(batch,cents));
        }
        if(result.stream().mapToLong(Allocation::amountCents).sum()!=amount) throw conflict("各批次分摊金额之和必须与票面金额相等");
        return result;
    }
    private Paper upload(Account actor,long file,String number) {
        var source=files.bind(actor,file,"invoice");
        files.noPriorClaim(source.hash(),number);
        if(store.count("SELECT COUNT(*) FROM campus_purchase_paper WHERE school_id=1 AND (active_no=? OR active_hash=?)",
                number,source.hash())>0) throw conflict("发票号码或原件已登记，请核对原单");
        return new Paper(file,source.task(),number,source.hash());
    }
    private void register(long purchase,long invoice,Long credit,String kind,Paper paper) {
        db.update("""
            INSERT INTO campus_purchase_paper(school_id,purchase_id,invoice_id,credit_id,kind,upload_id,preview_id,
              invoice_no,file_hash,active) VALUES(1,?,?,?,?,?,?,?,?,1)
            """,purchase,invoice,credit,kind,paper.upload,paper.preview,paper.no,paper.hash);
    }
    String invoice(Account actor,Entry order,Fields f) {
        f.only("version","action","note","invoiceNo","amountCents","uploadId","batchIds","allocations");
        long id=order.row().id();
        long amount=Budgets.number(f,"amountCents",1,MAX_CENTS);
        var limits=new HashMap<Long,Long>();
        db.query("""
            SELECT b.id,b.amount_cents-COALESCE(SUM(s.applied_cents),0) FROM campus_purchase_batch b
            LEFT JOIN campus_purchase_share s ON s.school_id=b.school_id AND s.purchase_id=b.purchase_id
                AND s.batch_id=b.id AND s.state<>'returned'
            WHERE b.school_id=1 AND b.purchase_id=? AND b.status='accepted' GROUP BY b.id
            """,r->{ limits.put(r.getLong(1),r.getLong(2)); },id);
        var parts=parse(f,limits,amount);
        if(amount>order.row().heldCents()) throw conflict("发票金额超过采购预占余额");
        settlement.check(amount,parts.size());
        var paper=upload(actor,f.id("uploadId"),number(f,"invoiceNo"));
        db.update("""
            INSERT INTO campus_purchase_invoice(school_id,purchase_id,invoice_no,amount_cents,upload_id,file_hash,preview_id)
            VALUES(1,?,?,?,?,?,?)
            """,id,paper.no,amount,paper.upload,paper.hash,paper.preview);
        long invoice=store.insertedId();
        register(id,invoice,null,"blue",paper);
        for(var a:parts) db.update("""
            INSERT INTO campus_purchase_allocation(school_id,purchase_id,invoice_id,batch_id,amount_cents) VALUES(1,?,?,?,?)
            """,id,invoice,a.batchId,a.amountCents);
        return "发票登记 "+paper.no;
    }

    String request(Account actor,Entry order,Fields f,String note) {
        long purchase=order.row().id(),invoice=f.id("invoiceId");
        long amount=Budgets.number(f,"amountCents",1,MAX_CENTS);
        var state=db.queryForList("""
            SELECT state FROM campus_purchase_invoice i WHERE school_id=1 AND purchase_id=? AND id=?
            AND state IN ('verified','rejected','settled') AND NOT EXISTS
             (SELECT 1 FROM campus_purchase_credit c WHERE c.school_id=i.school_id AND c.invoice_id=i.id AND c.state='pending')
            """,String.class,purchase,invoice).stream().findFirst().orElseThrow(()->conflict("原票尚在审核或已申请红冲"));
        boolean exchange=state.equals("settled");
        if(exchange && store.accounts(order.reviewer()).stream().noneMatch(a->PurchaseBook.member(a) && order.finance(a)))
            throw conflict("原采购财务复核人不可用，请先配置有效代理再申请换票");
        if(exchange) f.only("version","action","note","invoiceId","invoiceNo","uploadId","amountCents","allocations",
            "replacementNo","replacementUploadId");
        else f.only("version","action","note","invoiceId","invoiceNo","uploadId","amountCents","allocations");
        var limits=new HashMap<Long,Long>();
        for(var s:shares(purchase)) if(s.invoiceId==invoice && s.remaining>0) limits.put(s.batchId,s.remaining);
        var parts=parse(f,limits,amount);
        for(var p:parts) limits.compute(p.batchId,(k,v)->v-p.amountCents);
        long net=limits.values().stream().mapToLong(Long::longValue).sum();
        if(!exchange && net>0) settlement.check(net,(int)limits.values().stream().filter(v->v>0).count());
        var red=upload(actor,f.id("uploadId"),number(f,"invoiceNo"));
        db.update("""
            INSERT INTO campus_purchase_credit(school_id,purchase_id,invoice_id,amount_cents,exchange,note)
            VALUES(1,?,?,?,?,?)
            """,purchase,invoice,amount,exchange,note);
        long credit=store.insertedId();
        register(purchase,invoice,credit,"red",red);
        if(exchange) {
            var replacement=upload(actor,f.id("replacementUploadId"),number(f,"replacementNo"));
            register(purchase,invoice,credit,"replacement",replacement);
        }
        for(var a:parts) db.update("""
            INSERT INTO campus_purchase_credit_part(school_id,purchase_id,invoice_id,credit_id,batch_id,amount_cents)
            VALUES(1,?,?,?,?,?)
            """,purchase,invoice,credit,a.batchId,a.amountCents);
        return exchange?"申请红冲换票":"申请红字冲销";
    }
    private List<CreditRow> credits(long purchase) {
        return db.query("""
            SELECT c.id,c.invoice_id,c.amount_cents,c.state,c.note,c.opinion,c.created_at,
              r.upload_id,r.preview_id,r.invoice_no,r.file_hash,b.upload_id,b.preview_id,b.invoice_no,b.file_hash
            FROM campus_purchase_credit c JOIN campus_purchase_paper r ON r.school_id=c.school_id AND r.credit_id=c.id AND r.kind='red'
            LEFT JOIN campus_purchase_paper b ON b.school_id=c.school_id AND b.credit_id=c.id AND b.kind='replacement'
            WHERE c.school_id=1 AND c.purchase_id=? ORDER BY c.id
            """,(r,n)->new CreditRow(r.getLong(1),r.getLong(2),r.getLong(3),r.getString(4),r.getString(5),r.getString(6),
                r.getTimestamp(7).toInstant().toString(),new Paper(r.getLong(8),r.getLong(9),r.getString(10),r.getBytes(11)),
                r.getLong(12)==0?null:new Paper(r.getLong(12),r.getLong(13),r.getString(14),r.getBytes(15))),purchase);
    }
    private PurchaseFiles.Inspection inspect(Paper p,String supplier,long amount,boolean red,boolean visible) {
        return files.bill(p.preview,supplier,amount,p.no,red,visible);
    }
    Map<Long,List<Credit>> details(Entry order,Account actor) {
        long id=order.row().id();
        boolean visible=order.privateFiles(actor);
        String supplier=order.row().supplier();
        var result=new HashMap<Long,List<Credit>>();
        for(var c:credits(id)) {
            var parts=db.query("""
                SELECT batch_id,amount_cents FROM campus_purchase_credit_part WHERE school_id=1 AND purchase_id=? AND credit_id=?
                ORDER BY batch_id
                """,(r,n)->new Allocation(r.getLong(1),r.getLong(2)),id,c.id);
            var b=c.replacement;
            var row=new Credit(c.id,c.red.no,c.amount,c.state,parts,visible?files.file(c.red.upload):null,
                inspect(c.red,supplier,c.amount,true,visible).review(),order.finance(actor)&&c.state.equals("pending"),
                b==null?"":b.no,b==null||!visible?null:files.file(b.upload),
                b==null?null:inspect(b,supplier,c.amount,false,visible).review(),visible?c.note:"",visible?c.opinion:"",c.at);
            result.computeIfAbsent(c.invoice,k->new ArrayList<>()).add(row);
        }
        return result;
    }
    String review(Account actor,Entry order,Fields f,boolean approve,String note) {
        f.only("version","action","note","creditId");
        long id=order.row().id(),credit=f.id("creditId");
        var c=credits(id).stream().filter(it->it.id==credit && it.state.equals("pending"))
            .findFirst().orElseThrow(()->conflict("红冲申请已处理或不属于本单"));
        if(approve) {
            var supplier=order.row().supplier();
            inspect(c.red,supplier,c.amount,true,true).confirm();
            files.noPriorClaim(c.red.hash,c.red.no);
            if(c.replacement!=null) {
                inspect(c.replacement,supplier,c.amount,false,true).confirm();
                files.noPriorClaim(c.replacement.hash,c.replacement.no);
            }
            if(store.count("""
                SELECT COUNT(*) FROM campus_purchase_invoice i WHERE i.school_id=1 AND i.purchase_id=? AND i.id=?
                AND IF(?,i.state='settled',i.state IN ('verified','rejected'))
                """,id,c.invoice,c.replacement!=null)!=1) throw conflict("原票状态已变化，请刷新核对");
        } else db.update("UPDATE campus_purchase_paper SET active=0 WHERE school_id=1 AND credit_id=?",credit);
        if(db.update("""
            UPDATE campus_purchase_credit SET state=?,opinion=?,reviewer_id=?,reviewed_at=CURRENT_TIMESTAMP(3)
            WHERE school_id=1 AND purchase_id=? AND id=? AND state='pending'
            """,approve?"approved":"denied",note,actor.id(),id,credit)!=1) throw conflict("该红票已复核");
        return !approve?"红冲退回":c.replacement==null?"红字冲销通过":"等额换票通过";
    }
}
