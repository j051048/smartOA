package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;
import org.springframework.transaction.support.TransactionTemplate;

import static cn.campus.office.platform.OfficeError.conflict;

/** Lock the same revision as an approval. A worker writes only its own task, never the signed record. */
@Service @Profile("local")
class FinanceFollowups {
    private final OfficeStore store;
    private final VoucherStore revisions;
    private final TransactionTemplate tx;
    private final WxInbox inbox;
    FinanceFollowups(OfficeStore store,VoucherStore revisions,TransactionTemplate tx,WxInbox inbox) {
        this.store=store; this.revisions=revisions; this.tx=tx; this.inbox=inbox;
    }
    record Status(String token,boolean waiting) {}
    record Watch(long reviewer,String checked,String notified,long change) {
        boolean changed(Status status) { return !checked.equals(status.token); }
    }

    Watch find(long id) {
        return store.db.query("""
            SELECT owner_id,checked_sources,notified_sources,change_id FROM campus_finance_responsibility
            WHERE school_id=1 AND revision_id=?
            """,(r,n)->new Watch(r.getLong(1),r.getString(2),r.getString(3),r.getLong(4)),id)
            .stream().findFirst().orElse(null);
    }

    // A queued -> running transition contains no new result. Include attempt numbers for terminal retries.
    Status sources(long id,boolean lock) {
        var rows=store.db.query("""
            SELECT a.id,f.state,f.attempt,j.state,j.attempt,t.state,t.attempt_count
            FROM campus_attachment a
            LEFT JOIN campus_finance_review f ON f.school_id=a.school_id AND f.attachment_id=a.id
            LEFT JOIN campus_joint_source j ON j.school_id=a.school_id AND j.attachment_id=a.id
            LEFT JOIN campus_contract_report c ON c.school_id=a.school_id AND c.attachment_id=a.id
            LEFT JOIN campus_risk_task t ON t.school_id=c.school_id AND t.id=c.task_id
            WHERE a.school_id=1 AND a.revision_id=? ORDER BY a.id
            """+(lock?" FOR UPDATE":""),(r,n)->source(r),id);
        return status(rows);
    }
    static String source(java.sql.ResultSet r) throws java.sql.SQLException {
        var s=new StringBuilder().append(r.getLong(1));
        for(int col=2;col<=6;col+=2) {
            String state=Objects.toString(r.getString(col),"-");
            s.append('/').append(state.equals("queued") || state.equals("running") ? "*" : state+r.getInt(col+1));
        }
        return s.toString();
    }
    static Status status(List<String> rows) {
        String raw=String.join("|",rows);
        return new Status(HexFormat.of().formatHex(OfficeStore.digest(raw.getBytes(StandardCharsets.UTF_8))),raw.contains("*"));
    }

    void sign(long id,long actor,Status s) {
        store.db.update("""
            INSERT INTO campus_finance_watch(school_id,revision_id,reviewer_id,checked_sources,monitoring)
            VALUES(1,?,?,?,?)
            """,id,actor,s.token,s.waiting);
    }
    boolean unsettled(long id) {
        var w=find(id);
        return w!=null && w.changed(sources(id,true));
    }
    void requireSettled(long id) {
        if(unsettled(id))
            throw conflict("二审后有新的识别结果，请当前财务负责人先完成跟进，或退回补件。");
    }
    void close(long id,Status s) {
        store.db.update("""
            UPDATE campus_finance_watch SET checked_sources=?,notified_sources=NULL,monitoring=?,checked_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND revision_id=?
            """,s.token,s.waiting,id);
        acknowledge(id);
    }
    private void acknowledge(long id) {
        store.db.update("""
            UPDATE campus_wx_message SET read_at=COALESCE(read_at,UTC_TIMESTAMP(3)),
                delivery=IF(delivery IN ('queued','retry'),'skipped',delivery)
            WHERE school_id=1 AND module='claim' AND object_id=? AND kind='todo' AND event_key LIKE 'finance-%'
            """,id);
        store.db.update("""
            UPDATE campus_notification SET read_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND revision_id=? AND stage=2 AND kind='pending' AND read_at IS NULL
            """,id);
    }
    static void resumed(OfficeStore store,long id) {
        store.db.update("UPDATE campus_finance_watch SET monitoring=TRUE WHERE school_id=1 AND revision_id=?",id);
    }

    @Scheduled(fixedDelay=3500,initialDelay=5500)
    void poll() {
        var ids=store.db.queryForList("""
            SELECT revision_id FROM campus_finance_watch WHERE school_id=1 AND monitoring=TRUE
            ORDER BY checked_at,revision_id LIMIT 25
            """,Long.class);
        for(long id:ids) tx.executeWithoutResult(v->{
            revisions.lock(id);
            refresh(id,sources(id,true),false);
        });
    }
    // Under the same revision and recognition locks used for signing, processing and polling.
    void redirect(long id,Status s) {
        acknowledge(id);
        refresh(id,s,true);
    }
    private void refresh(long id,Status s,boolean changedOwner) {
        var w=find(id);
        if(w==null) return;
        boolean changed=w.changed(s);
        if(changed && (changedOwner || !s.token.equals(w.notified))) {
            if(!changedOwner && w.notified!=null) acknowledge(id);
            store.db.update("""
                INSERT INTO campus_notification(school_id,recipient_id,revision_id,stage,kind)
                VALUES(1,?,?,2,'pending')
                ON DUPLICATE KEY UPDATE read_at=NULL,created_at=UTC_TIMESTAMP(3)
                """,w.reviewer,id);
            String key="finance-"+Base64.getUrlEncoder().withoutPadding().encodeToString(
                OfficeStore.digest((w.change+"/"+s.token).getBytes(StandardCharsets.UTF_8)));
            inbox.add(w.reviewer,"claim",id,key,"todo","财务复核跟进","请核查二审后的新增识别结果并登记跟进措施");
            store.audit(w.reviewer,"finance_late_notice",id);
        }
        store.db.update("""
            UPDATE campus_finance_watch SET notified_sources=?,monitoring=?,checked_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND revision_id=?
            """,changed?s.token:null,s.waiting,id);
    }
}
