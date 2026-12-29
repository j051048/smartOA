package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.PurchaseBook.Entry;
import static cn.campus.office.platform.OfficeError.*;

/** An internal posting capability. The public claim API accepts no purchase identifiers or spend overrides. */
@Service @Profile("local")
class PurchaseSettlement {
    private final PurchaseBook book;
    private final OfficeStore store;
    private final BudgetService budgets;
    private final MaterialCatalog catalog;
    private final ClaimSubmissions submissions;
    PurchaseSettlement(PurchaseBook book,BudgetService budgets,MaterialCatalog catalog,ClaimSubmissions submissions) {
        this.book=book; this.store=book.store; this.budgets=budgets; this.catalog=catalog; this.submissions=submissions;
    }

    record Transfer(Entry order,long invoiceId,long amount,Set<Long> sources) {
        boolean replaces(OfficeStore store,ClaimAccess.Claim old) {
            return old.state().equals("rejected") && store.count("""
                SELECT COUNT(*) FROM campus_purchase_invoice i JOIN campus_purchase_claim l
                ON l.school_id=i.school_id AND l.purchase_id=i.purchase_id AND l.invoice_id=i.id
                WHERE i.school_id=1 AND i.id=? AND i.purchase_id=? AND i.state='rejected'
                  AND i.current_claim=? AND l.revision_id=i.current_claim
                """,invoiceId,order.row().id(),old.id())==1;
        }
        void bind(OfficeStore store,BudgetService budgets,Account actor,long id,long cents) {
            var row=order.row();
            if(actor.id()!=order.owner() || actor.unitId()!=order.unit() || cents!=amount) throw forbidden();
            if(store.db.update("""
                UPDATE campus_purchase_invoice SET state='claimed',current_claim=?
                WHERE school_id=1 AND purchase_id=? AND id=? AND amount_cents=? AND state IN ('verified','rejected')
                """,id,row.id(),invoiceId,cents)!=1) throw conflict("发票已转报账或未通过核对");
            store.db.update("INSERT INTO campus_purchase_claim(school_id,purchase_id,invoice_id,revision_id) VALUES(1,?,?,?)",
                row.id(),invoiceId,id);
            budgets.movePurchase(actor,row.id(),order.choice(),cents,id,false,row.warning());
        }
    }
    record Mapping(String invoice,String receipt,boolean contract) {
        static Mapping of(MaterialRules.Rule rule,int batches) {
            var limits=new HashMap<String,Integer>();
            for(var item:rule.requirements()) limits.put(item.code(),item.max());
            String bill=limits.containsKey("invoice")?"invoice":"voucher";
            String proof=limits.containsKey("receipt")?"receipt":limits.containsKey("voucher")?"voucher":"";
            if(!limits.containsKey(bill)) throw conflict("该档制度尚未配置发票或通用凭证，请联系财务");
            if(!proof.isEmpty() && limits.get(proof)<batches+(proof.equals(bill)?1:0))
                throw conflict("本批次签收单超过制度允许份数，请拆分开票或联系财务");
            boolean contract=limits.containsKey("contract");
            int min=0;
            for(var item:rule.requirements()) {
                int used=(item.code().equals(bill)?1:0)+(item.code().equals(proof)?batches:0)+(item.code().equals("contract")?1:0);
                min+=Math.max(item.min(),used);
            }
            if(min>8) throw conflict("自动带入与必备材料合计超过八份，请拆分开票");
            return new Mapping(bill,proof,contract);
        }
    }
    void check(long cents,int count) { Mapping.of(catalog.current().match("procurement",cents),count); }

    String post(Account actor,Entry order,Fields f,String note) {
        f.only("version","action","note","invoiceId","attachmentIds","materialCodes","ruleVersion");
        var row=order.row();
        long invoice=f.id("invoiceId");
        record Bill(long amount,long upload,Long prior,String number) {}
        var bill=store.db.query("""
            SELECT amount_cents,upload_id,current_claim,invoice_no FROM campus_purchase_invoice
            WHERE school_id=1 AND purchase_id=? AND id=? AND state IN ('verified','rejected') FOR UPDATE
            """,(r,n)->new Bill(r.getLong(1),r.getLong(2),r.getObject(3,Long.class),r.getString(4)),row.id(),invoice)
            .stream().findFirst().orElseThrow(()->conflict("请选择已核对且尚未转报账的发票"));
        record Proof(long id,String batch,long amount) {}
        var batches=store.db.query("""
            SELECT receipt_id,batch_no,amount_cents FROM campus_purchase_batch
            WHERE school_id=1 AND purchase_id=? AND invoice_id=? AND status='accepted' ORDER BY id
            """,(r,n)->new Proof(r.getLong(1),r.getString(2),r.getLong(3)),row.id(),invoice);
        if(batches.isEmpty() || batches.stream().mapToLong(Proof::amount).sum()!=bill.amount)
            throw conflict("验收批次与发票金额不一致");
        var rule=catalog.current();
        if(rule.policy().version()!=f.id("ruleVersion")) throw conflict("材料制度已变更，请重新核对");
        var mapping=Mapping.of(rule.match("procurement",bill.amount),batches.size());
        var ids=new ArrayList<Long>();
        var codes=new ArrayList<String>();
        ids.add(bill.upload); codes.add(mapping.invoice);
        if(!mapping.receipt.isEmpty()) for(var b:batches) { ids.add(b.id); codes.add(mapping.receipt); }
        if(mapping.contract) { ids.add(order.contract()); codes.add("contract"); }
        var transfer=new Transfer(order,invoice,bill.amount,Set.copyOf(ids));
        if(!(f.data().get("attachmentIds") instanceof List<?> extra) || !(f.data().get("materialCodes") instanceof List<?> types)
                || extra.size()!=types.size() || ids.size()+extra.size()>8) throw invalid("请逐项核对补充材料，整单最多八份");
        for(int i=0;i<extra.size();i++) {
            String type=MaterialPreviewApi.code(types.get(i));
            if(type.equals("invoice")) throw invalid("每张发票请单独登记对账");
            ids.add(Fields.positive(extra.get(i))); codes.add(type);
        }
        var payload=new HashMap<String,Object>();
        payload.put("requestId",UUID.randomUUID().toString());
        payload.put("category","procurement");
        payload.put("title",row.no()+" · "+row.title().substring(0,row.title().offsetByCodePoints(0,
            Math.min(75,row.title().codePointCount(0,row.title().length())))));
        payload.put("description","供应商 "+row.supplier()+"，发票 "+bill.number+"，验收批次 "+
            String.join("、",batches.stream().map(Proof::batch).toList())+"。"+note);
        payload.put("amountCents",bill.amount);
        payload.put("attachmentIds",ids);
        payload.put("materialCodes",codes);
        payload.put("ruleVersion",rule.policy().version());
        if(bill.prior!=null) {
            payload.put("previousId",bill.prior);
            payload.put("resubmissionNote",note);
        }
        var result=submissions.post(actor,payload,0,transfer);
        return "转报账 "+result.claimNo()+" · 第 "+result.revision()+" 版";
    }

    // Called under the claim lock. Lock the purchase before the annual plan to serialize with partial settlements.
    void finish(Account actor,ClaimAccess.Claim claim,boolean archive) {
        var links=store.db.queryForList("""
            SELECT purchase_id FROM campus_purchase_claim WHERE school_id=1 AND revision_id=?
            """,Long.class,claim.id());
        if(links.isEmpty()) {
            if(archive && store.count("""
                SELECT COUNT(*) FROM campus_attachment a LEFT JOIN campus_finance_review f
                  ON f.school_id=a.school_id AND f.attachment_id=a.id AND f.revision_id=a.revision_id
                JOIN campus_purchase_invoice i ON i.school_id=a.school_id
                  AND (i.active_hash=a.content_sha256 OR i.active_no=f.invoice_number)
                WHERE a.school_id=1 AND a.revision_id=?
                """,claim.id())>0) throw conflict("该发票已有采购对账记录，请退回并核对来源");
            budgets.settle(actor,claim,archive);
            return;
        }
        long id=links.getFirst();
        var order=book.get(store.user(claim.submitterId()),id,true);
        if(!order.row().state().equals("active") || store.db.update("""
            UPDATE campus_purchase_invoice SET state=? WHERE school_id=1 AND purchase_id=? AND current_claim=?
            AND amount_cents=? AND state='claimed'
            """,archive?"settled":"rejected",id,claim.id(),claim.amountCents())!=1)
            throw conflict("采购核销状态已变更，请刷新");
        budgets.settle(actor,claim,archive);
        if(!archive) budgets.movePurchase(actor,id,order.choice(),claim.amountCents(),null,true,order.row().warning());
        else if(order.row().spentCents()+claim.amountCents()==order.row().amountCents())
            store.db.update("UPDATE campus_purchase SET state='closed' WHERE school_id=1 AND id=?",id);
        book.event(actor,id,archive?"核销完成":"报账退回",claim.claimNo()+(archive?" 已审批归档。":" 已恢复采购预占，请按退回意见重新提交。"),null);
    }
}
