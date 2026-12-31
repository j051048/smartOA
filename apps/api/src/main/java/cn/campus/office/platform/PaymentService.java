package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.platform.PaymentBook.*;

/** Invoked inside the API's transaction. Only reservation takes the exclusive school lock.
 * Subsequent writes serialize per batch and have a separate optimistic version per item. */
@Service @Profile("local")
class PaymentService {
    private final OfficeStore store;
    private final PaymentBook book;
    private final ApprovalRouting routing;
    private final VoucherStore revisions;
    private final FinanceFollowups followups;
    private final WxEvents wx;
    private static final ZoneId SCHOOL_TIME=ZoneId.of("Asia/Shanghai");
    PaymentService(OfficeStore store,PaymentBook book,ApprovalRouting routing,VoucherStore revisions,FinanceFollowups followups,WxEvents wx) {
        this.wx=wx;
        this.store=store; this.book=book; this.routing=routing; this.revisions=revisions; this.followups=followups;
    }
    static String number(String prefix) {
        return prefix+LocalDate.now(SCHOOL_TIME).toString().replace("-","")+"-"+UUID.randomUUID().toString().substring(0,13).toUpperCase(Locale.ROOT);
    }
    private void event(Account actor,long batch,Long item,String code,String label,String note) {
        store.db.update("""
            INSERT INTO campus_pay_event(school_id,batch_id,item_id,actor_id,action,note) VALUES(1,?,?,?,?,?)
            """,batch,item,actor.id(),label,note);
        store.audit(actor.id(),"pay_"+code,item==null?batch:item);
        if(!code.equals("red")) wx.payment(batch,item,code);
    }
    private static void version(long actual,long expected) {
        if(actual!=expected) throw conflict("付款记录已更新，请刷新后核对");
    }
    static LocalDate date(Fields f,String key,LocalDate first) {
        try {
            var d=LocalDate.parse(f.text(key,10));
            if(!d.isBefore(first) && !d.isAfter(LocalDate.now(SCHOOL_TIME))) return d;
        } catch(DateTimeException ignored) {}
        throw invalid("日期应在 "+first+" 至今天之间，请按年-月-日填写");
    }
    private static LocalDate day(PaymentLedger.Claim claim) {
        return Instant.parse(claim.archivedAt()).atZone(SCHOOL_TIME).toLocalDate();
    }
    private List<PaymentLedger.Claim> check(List<Long> ids,String expected) {
        ids.forEach(revisions::lock);
        var rows=PaymentLedger.claims(store,ids);
        if(rows.size()!=ids.size() || rows.stream().anyMatch(c->!c.status().equals(expected) || !c.issue().isEmpty()))
            throw conflict("归档、经费、付款状态或风险跟进已变化，请重新核对四方对账");
        for(long id:ids) followups.requireSettled(id);
        return rows;
    }

    /** Caller holds the school's shared policy lock and the archived revision's write lock.
     * Only a newly archived, separately signed claim can use its existing approvals.
     * A retry after a failure/reversal must always go through the manual approval path. */
    void onArchive(Account actor,long revision) {
        if(!SchoolModules.current(store).budgets()) return;
        var policy=PaymentPolicyApi.current(store);
        if(!policy.mode().equals("simple") || store.count(
            "SELECT COUNT(*) FROM campus_travel_claim WHERE school_id=1 AND revision_id=?",revision)>0) return;
        var rows=PaymentLedger.claims(store,List.of(revision));
        var claim=rows.isEmpty()?null:rows.getFirst();
        var signatures=store.db.query("""
            SELECT stage,slot,actor_id FROM campus_approval_record
            WHERE school_id=1 AND revision_id=? AND decision='approved' AND stage IN (2,4)
            """,(r,i)->new Signature(r.getInt(1),r.getInt(2),r.getLong(3)),revision);
        long maker=principal(signatures,2),leader=principal(signatures,4);
        Long cashier=policy.cashierId();
        String reason="";
        if(claim==null || !claim.selectable() || !claim.issue().isEmpty()) reason="请先核对预算、归档和风险跟进";
        else if(maker==0 || leader==0 || maker==leader || !qualified(maker,2) || !qualified(leader,4))
            reason="原单缺少在岗的独立财务或校领导签署，请人工组批";
        else if(cashier==null || !qualified(cashier,2)) reason="默认出纳不可用，请重新指定出纳";
        else if(cashier==claim.submitterId() || maker==claim.submitterId() || leader==claim.submitterId()
            || signatures.stream().anyMatch(s->s.actor()==cashier))
            reason="申请人、原单财务和校领导签署人须与出纳分离，请人工组批";
        else if(followups.unsettled(revision)) reason="有新的识别结果，请财务先跟进";

        Long batch=null;
        if(reason.isEmpty()) {
            // decision_by and decided_at identify the underlying signed approval, never a fabricated second vote.
            String key="archive:"+revision;
            var digest=OfficeStore.digest((key+"/"+policy.version()+"/"+cashier).getBytes(StandardCharsets.UTF_8));
            int inserted=store.db.update("""
                INSERT INTO campus_pay_batch(school_id,batch_no,unit_id,creator_id,cashier_id,approver_id,
                    request_id,request_hash,total_cents,state,note,decision_by,decided_at,opinion)
                SELECT 1,?,?,?,?,?,?,?,?,'approved',?,actor_id,decided_at,'沿用报账校领导签署，免付款二次审批'
                FROM campus_approval_record WHERE school_id=1 AND revision_id=? AND stage=4 AND slot=0
                    AND actor_id=? AND decision='approved'
                """,number("FK"),claim.unitId(),maker,cashier,leader,key,digest,claim.amountCents(),
                "简易模式自动分配 · 规则版本 "+policy.version(),revision,leader);
            if(inserted!=1) throw conflict("请核对归档签署记录");
            batch=store.insertedId();
            store.db.update("""
                INSERT INTO campus_pay_item(school_id,batch_id,revision_id,active_revision,amount_cents,state)
                VALUES(1,?,?,?,?,'ready')
                """,batch,revision,revision,claim.amountCents());
        }
        store.db.update("""
            INSERT INTO campus_pay_dispatch(school_id,revision_id,policy_version,batch_id,reason)
            VALUES(1,?,?,?,?)
            """,revision,policy.version(),batch,reason);
        if(batch!=null) event(actor,batch,null,"ready","归档自动派付","沿用原单签署，未发起银行转账");
        else store.audit(actor.id(),"pay_manual",revision);
    }

    private record Signature(int stage,int slot,long actor) {}
    private static long principal(List<Signature> signatures,int stage) {
        return signatures.stream().filter(s->s.stage()==stage && s.slot()==0).mapToLong(Signature::actor).findFirst().orElse(0);
    }
    private boolean qualified(long user,int stage) {
        return store.accounts(user).stream().anyMatch(a->Routing.qualified(a,stage,0));
    }

    long create(Account actor,Fields f) {
        if(!actor.has("finance")) throw forbidden();
        f.only("requestId","revisionIds","cashierId","note");
        String key=f.text("requestId",64),note=f.text("note",200,false);
        if(!key.matches("[a-zA-Z0-9_-]{8,64}")) throw invalid("付款请求编号格式不正确");
        var ids=f.list("revisionIds",50).stream().map(Fields::positive).sorted().toList();
        if(new HashSet<>(ids).size()!=ids.size()) throw invalid("报账单不能重复勾选");
        long cashier=f.id("cashierId");
        var hash=OfficeStore.digest((actor.id()+"/"+cashier+"/"+ids+"/"+note).getBytes(StandardCharsets.UTF_8));
        var existing=store.db.query("SELECT id,request_hash FROM campus_pay_batch WHERE school_id=1 AND request_id=?",(r,n)->{
            if(!Arrays.equals(hash,r.getBytes(2))) throw conflict("该请求号已用于其他批次内容");
            return r.getLong(1);
        },key);
        if(!existing.isEmpty()) return existing.getFirst();
        if(cashier==actor.id()) throw conflict("制单财务与出纳必须分开");
        routing.candidate(cashier,2,actor.unitId());
        var claims=check(ids,"waiting");
        long unit=claims.getFirst().unitId();
        var reserved=new HashSet<Long>();
        reserved.add(cashier);
        long sum=0;
        for(var c:claims) {
            if(c.unitId()!=unit) throw conflict("请按报账时的部门分批送审");
            if(c.submitterId()==cashier || c.submitterId()==actor.id()) throw conflict("报账人不能为自己的单据制单或付款");
            reserved.add(c.submitterId());
            sum=Math.addExact(sum,c.amountCents());
        }
        long principal=Routing.assign(actor,store.approvers(),routing.route(unit).approvers(),List.of(4),reserved).getFirst().id();
        store.db.update("""
            INSERT INTO campus_pay_batch(school_id,batch_no,unit_id,creator_id,cashier_id,approver_id,request_id,request_hash,total_cents,state,note)
            VALUES(1,?,?,?,?,?,?,?,?,'pending',?)
            """,number("FK"),unit,actor.id(),cashier,principal,key,hash,sum,note);
        long id=store.insertedId();
        store.db.batchUpdate("""
            INSERT INTO campus_pay_item(school_id,batch_id,revision_id,active_revision,amount_cents,state)
            VALUES(1,?,?,?,?,'pending')
            """,claims,50,(p,c)->{p.setLong(1,id);p.setLong(2,c.id());p.setLong(3,c.id());p.setLong(4,c.amountCents());});
        event(actor,id,null,"batch","提交付款批次",note);
        return id;
    }

    private Group lock(Account actor,long batch) {
        if(store.db.queryForList("SELECT id FROM campus_pay_batch WHERE school_id=1 AND id=? FOR UPDATE",
            Long.class,batch).isEmpty()) throw missing();
        return book.group(actor,batch);
    }
    void decide(Account actor,long id,Fields f) {
        f.only("version","approve","opinion");
        var g=lock(actor,id);
        var b=g.batch();
        if(!actor.has("school_leader") || actor.id()!=g.reviewer()) throw forbidden();
        version(b.version(),f.id("version"));
        if(!b.canApprove() || b.items().isEmpty()) throw conflict("仅待审批的批次可以处理");
        boolean approve=f.flag("approve");
        var opinion=f.text("opinion",200);
        if(approve) {
            check(b.items().stream().map(Item::revisionId).sorted().toList(),"pending");
            if(g.lines().stream().anyMatch(l->l.applicant()==actor.id())) throw forbidden();
        }
        store.db.update("""
            UPDATE campus_pay_batch SET state=?,decision_by=?,opinion=?,decided_at=UTC_TIMESTAMP(3),version_no=version_no+1
            WHERE school_id=1 AND id=?
            """,approve?"approved":"rejected",actor.id(),opinion,id);
        int changed=store.db.update("""
            UPDATE campus_pay_item SET state=?,active_revision=IF(?,revision_id,NULL),version_no=version_no+1
            WHERE school_id=1 AND batch_id=? AND state='pending'
            """,approve?"ready":"rejected",approve,id);
        if(changed!=b.items().size()) throw conflict("批次明细发生变化");
        event(actor,id,null,approve?"approve":"reject",(actor.id()==g.principal()?"":"代理")+(approve?"批准付款":"退回批次"),opinion);
    }

    record Action(Account actor,long batch,Line line) {
        Item item() { return line.item(); }
        long id() { return item().id(); }
        void stage(String... stages) {
            if(!List.of(stages).contains(item().state())) throw conflict("当前付款状态不允许该操作，请刷新");
        }
    }
    static void permit(boolean allowed) { if(!allowed) throw forbidden(); }
    Group parent(Account actor,long itemId,boolean write) {
        long batch=store.db.queryForList("SELECT batch_id FROM campus_pay_item WHERE school_id=1 AND id=?",Long.class,itemId)
            .stream().findFirst().orElseThrow(OfficeError::missing);
        var group=write?lock(actor,batch):book.group(actor,batch);
        permit(group.visible(actor));
        return group;
    }
    Action action(Account actor,long id,long expected) {
        var g=parent(actor,id,true);
        var l=g.line(id);
        version(l.item().version(),expected);
        if(!g.batch().state().equals("approved")) throw conflict("请先完成批次审批");
        return new Action(actor,g.batch().id(),l);
    }
    static long matchedAmount(Fields input,long expected) {
        long amount=input.id("bankAmountCents");
        if(amount!=expected) throw conflict("银行实录金额与本笔报账金额不一致，请先核对银行流水");
        return amount;
    }
    private void reference(Action a,String kind,String ref,Fields f) {
        long amount=matchedAmount(f,a.item().amountCents());
        if(!ref.matches("[A-Za-z0-9._/-]{4,64}")) throw invalid("流水号须为 4 至 64 位英数字或 . _ / -");
        if(store.count("SELECT COUNT(*) FROM campus_travel_money WHERE school_id=1 AND active_ref=UPPER(?)",ref)>0 ||
            store.count("SELECT COUNT(*) FROM campus_pay_reference WHERE school_id=1 AND bank_ref=?",ref)>0)
            throw conflict("该银行流水号已登记，请核对原付款或冲正记录");
        store.db.update("INSERT INTO campus_pay_reference(school_id,item_id,kind,bank_ref,amount_cents,actor_id) VALUES(1,?,?,?,?,?)",
            a.id(),kind,ref,amount,a.actor.id());
    }

    void register(Action a,Fields f) {
        a.stage("ready");
        permit(a.item().canPay());
        if(f.flag("success")) {
            f.only("version","success","bankRef","paidOn","bankAmountCents");
            var claim=check(List.of(a.item().revisionId()),"ready").getFirst();
            var date=date(f,"paidOn",day(claim));
            String ref=f.text("bankRef",64);
            reference(a,"payment",ref,f);
            store.db.update("UPDATE campus_pay_item SET state='paid',paid_on=?,version_no=version_no+1 WHERE school_id=1 AND id=?",date,a.id());
            event(a.actor,a.batch,a.id(),"register","出纳登记付款",ref);
        } else {
            String reason=f.only("version","success","reason").text("reason",200);
            store.db.update("UPDATE campus_pay_item SET state='failed',active_revision=NULL,version_no=version_no+1 WHERE school_id=1 AND id=?",a.id());
            event(a.actor,a.batch,a.id(),"fail","未付款，释放待付",reason);
        }
    }
    void receipt(Action a,String filename,byte[] data) {
        a.stage("paid");
        if(!a.item().receiptName().isEmpty()) throw conflict("此笔付款已有回单");
        permit(a.item().canUpload());
        AttachmentsApi.mediaType(filename,data);
        var hash=OfficeStore.digest(data);
        if(store.count("SELECT COUNT(*) FROM campus_travel_money WHERE school_id=1 AND active_hash=?",hash)>0 ||
            store.count("SELECT COUNT(*) FROM campus_pay_receipt WHERE school_id=1 AND content_sha256=?",hash)>0)
            throw conflict("此回单已关联其他付款");
        store.db.update("""
            INSERT INTO campus_pay_receipt(school_id,item_id,file_name,content_sha256,payload,actor_id) VALUES(1,?,?,?,?,?)
            """,a.id(),filename,hash,data,a.actor.id());
        store.db.update("UPDATE campus_pay_item SET version_no=version_no+1 WHERE school_id=1 AND id=?",a.id());
        event(a.actor,a.batch,a.id(),"receipt","关联银行回单",filename);
    }
    void post(Action a,Fields f) {
        a.stage("paid");
        if(a.item().receiptName().isBlank()) throw conflict("请先上传银行回单");
        permit(a.item().canPost());
        check(List.of(a.item().revisionId()),"paid");
        f.only("version","entryDate","debitCode","creditCode","summary");
        var date=date(f,"entryDate",LocalDate.parse(a.item().paidOn()));
        String debit=f.text("debitCode",80),credit=f.text("creditCode",80),summary=f.text("summary",200);
        if(debit.equalsIgnoreCase(credit) || store.count("SELECT IF(?=?,1,0)",debit,credit)>0)
            throw invalid("借方、贷方请填写不同的会计科目");
        if(store.count("""
            SELECT COUNT(*) FROM campus_pay_receipt WHERE school_id=1 AND item_id=? AND content_sha256=UNHEX(SHA2(payload,256))
            """,a.id())!=1) throw conflict("回单校验未通过，请核对原件");
        var no=number("JZ");
        store.db.update("""
            INSERT INTO campus_pay_voucher(school_id,item_id,voucher_no,entry_date,direction,amount_cents,debit_code,credit_code,summary,actor_id)
            VALUES(1,?,?,?,1,?,?,?,?,?)
            """,a.id(),no,date,a.item().amountCents(),debit,credit,summary,a.actor.id());
        store.db.update("UPDATE campus_pay_item SET state='posted',version_no=version_no+1 WHERE school_id=1 AND id=?",a.id());
        event(a.actor,a.batch,a.id(),"post","生成凭证并入账",no);
    }
    void reverse(Action a,Fields f) {
        a.stage("paid","posted");
        permit(a.item().canReverse());
        var reason=f.only("version","reason").text("reason",200);
        store.db.update("""
            UPDATE campus_pay_item SET state='reversing',reverse_by=?,reverse_reason=?,version_no=version_no+1
            WHERE school_id=1 AND id=?
            """,a.actor.id(),reason,a.id());
        event(a.actor,a.batch,a.id(),"reverse","申请冲正",reason);
    }
    void review(Action a,Fields f) {
        a.stage("reversing");
        permit(a.item().canReview());
        String opinion=f.text("opinion",200);
        boolean posted=a.line.originalId()!=0;
        if(!f.flag("approve")) {
            f.only("version","approve","opinion");
            store.db.update("""
                UPDATE campus_pay_item SET state=?,reverse_by=NULL,reverse_reason=NULL,version_no=version_no+1
                WHERE school_id=1 AND id=?
                """,posted?"posted":"paid",a.id());
            event(a.actor,a.batch,a.id(),"deny_reverse","驳回冲正",opinion);
            return;
        }
        f.only("version","approve","opinion","reverseRef","reverseOn","bankAmountCents");
        var date=date(f,"reverseOn",LocalDate.parse(posted?a.line.entryDate():a.item().paidOn()));
        if(!PaymentLedger.claims(store,List.of(a.item().revisionId())).getFirst().status().equals("reversing"))
            throw conflict("四方对账存在差异，请先核查");
        reference(a,"reversal",f.text("reverseRef",64),f);
        if(posted) {
            String red=number("HZ");
            int count=store.db.update("""
                INSERT INTO campus_pay_voucher(school_id,item_id,voucher_no,entry_date,direction,amount_cents,
                    debit_code,credit_code,summary,actor_id,original_id)
                SELECT school_id,item_id,?,?,-1,amount_cents,debit_code,credit_code,CONCAT('冲正 ',voucher_no),?,id
                FROM campus_pay_voucher WHERE school_id=1 AND id=? AND item_id=? AND direction=1
                """,red,date,a.actor.id(),a.line.originalId(),a.id());
            if(count!=1) throw conflict("冲正未匹配到原记账凭证");
            event(a.actor,a.batch,a.id(),"red","生成红字凭证",red);
        }
        store.db.update("""
            UPDATE campus_pay_item SET state='reversed',reverse_on=?,active_revision=NULL,version_no=version_no+1
            WHERE school_id=1 AND id=?
            """,date,a.id());
        event(a.actor,a.batch,a.id(),"reversed","确认冲正并恢复待付",opinion);
    }
}
