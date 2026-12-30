package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.reimbursement.ApprovalRound;
import static cn.campus.office.platform.OfficeError.*;

@Service
@Profile("local")
class NoticeService {
    private final OfficeStore store;
    private final NamedParameterJdbcTemplate jdbc;
    private final ClaimAccess access;
    private final WxEvents wx;
    NoticeService(OfficeStore store,ClaimAccess access,WxEvents wx) {
        this.wx=wx;
        this.store=store;
        this.jdbc=new NamedParameterJdbcTemplate(store.db);
        this.access=access;
    }

    void pending(long id,long stage) {
        var people=store.db.queryForList("""
            SELECT user_id FROM campus_flow_assignment WHERE school_id=1 AND revision_id=? AND stage=? AND NOT signed
            """,Long.class,id,stage);
        if(people.isEmpty()) throw conflict("审批岗位缺失，无法派发待办");
        for(long recipient:people) {
            store.db.update("""
                INSERT INTO campus_notification(school_id,recipient_id,revision_id,stage,kind) VALUES(1,?,?,?,'pending')
                """,recipient,id,stage);
            wx.claim(recipient,id,stage,"pending");
        }
    }
    void signed(long id,long stage,long actor) {
        store.db.update("""
            UPDATE campus_notification SET read_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND revision_id=? AND stage=? AND recipient_id=? AND kind='pending' AND read_at IS NULL
            """,id,stage,actor);
    }
    void reassigned(long id,int stage,long recipient,long eventId) {
        store.db.update("""
            UPDATE campus_notification n SET read_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND revision_id=? AND stage=? AND kind='pending' AND read_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM campus_flow_assignment a WHERE a.school_id=n.school_id
                  AND a.revision_id=n.revision_id AND a.stage=n.stage AND a.user_id=n.recipient_id AND NOT a.signed)
            """,id,stage);
        store.db.update("""
            INSERT INTO campus_notification(school_id,recipient_id,revision_id,stage,kind) VALUES(1,?,?,?,'pending')
            ON DUPLICATE KEY UPDATE read_at=NULL,created_at=UTC_TIMESTAMP(3)
            """,recipient,id,stage);
        wx.claimReassigned(recipient,id,stage,eventId);
    }
    void outcome(long id,long stage,long submitter,String kind) {
        // Acting on a task also acknowledges its reminder when opened from the normal queue.
        store.db.update("""
            UPDATE campus_notification SET read_at=CURRENT_TIMESTAMP(3)
            WHERE school_id=1 AND revision_id=? AND stage=? AND kind='pending' AND read_at IS NULL
            """,id,stage);
        store.db.update("""
            INSERT INTO campus_notification(school_id,recipient_id,revision_id,stage,kind) VALUES(1,?,?,?,?)
            """,submitter,id,stage,kind);
        wx.claim(submitter,id,stage,kind);
    }

    private static final String FILTER="""
        WHERE n.school_id=1 AND n.recipient_id=:uid AND n.revision_id IN (
        """+ClaimAccess.VISIBLE_IDS+") ";
    private Map<String,Object> scope(Account actor) {
        if(actor.has("administrator") || actor.has("super_admin") ||
            (!actor.has("teacher") && Collections.disjoint(actor.roles(),OfficeStore.STEPS))) throw forbidden();
        return ClaimAccess.args(actor);
    }

    record Notice(long id,long claimId,String claimNo,String title,String body,String kind,String createdAt,boolean read) {}
    static Notice message(long id,long claim,String number,int revision,String kind,int stage,String time,boolean read,boolean handled) {
        return message(id,claim,number,revision,kind,stage,time,read,handled,null);
    }
    // null = pre-budget revision. Use the original warning, never a later plan's threshold.
    static Notice message(long id,long claim,String number,int revision,String kind,int stage,String time,boolean read,boolean handled,Boolean warning) {
        return message(id,claim,number,revision,kind,stage,time,read,handled,warning,stage+1);
    }
    private static Notice message(long id,long claim,String number,int revision,String kind,int stage,String time,
                                  boolean read,boolean handled,Boolean warning,int next) {
        String step=ApprovalRound.steps().get(stage-1);
        var title=switch(kind) {
            case "pending" -> handled?"已处理审批":"报账待审批";
            case "progress" -> "审批进度更新";
            case "rejected" -> "报账已退回";
            case "archived" -> "报账已归档";
            default -> throw new IllegalStateException("未知通知类型");
        };
        var detail=switch(kind) {
            case "pending" -> handled?step+"已处理，可查看记录。":"请在"+step+"环节核对材料并审批。";
            case "progress" -> step+"已通过，已转交"+ApprovalRound.steps().get(next-1)+"。";
            case "rejected" -> step+"退回了此版本，请查看审批意见。";
            case "archived" -> "全部审批已完成，可查看归档记录。";
            default -> throw new IllegalStateException("未知通知类型");
        };
        if(warning!=null) detail+=switch(kind) {
            case "pending" -> warning?"提交时预算使用率已达预警线。":"";
            case "rejected" -> "本版占用的经费已释放。";
            case "archived" -> "本版经费已扣减。";
            default -> "";
        };
        return new Notice(id,claim,number,title,"第 "+revision+" 版 · "+detail,kind,time,read);
    }
    List<Notice> list(Account actor) {
        return jdbc.query("""
            SELECT n.id,n.revision_id,c.claim_no,n.kind,n.stage,n.created_at,n.read_at,c.state,c.current_stage,c.revision_no,b.warning,
                (n.stage=2 AND n.kind='pending' AND EXISTS(
                    SELECT 1 FROM campus_finance_responsibility w WHERE w.school_id=n.school_id AND w.revision_id=n.revision_id
                      AND w.owner_id=n.recipient_id AND w.notified_sources IS NOT NULL)) AS followup,
                (SELECT MIN(a.stage) FROM campus_assignment a WHERE a.school_id=n.school_id
                    AND a.revision_id=n.revision_id AND a.stage>n.stage) AS next_stage,
                EXISTS(SELECT 1 FROM campus_approval_record p WHERE p.school_id=n.school_id AND p.revision_id=n.revision_id
                    AND p.actor_id=n.recipient_id AND p.stage=n.stage) AS handled
            FROM campus_notification n JOIN campus_claim_revision c ON c.school_id=n.school_id AND c.id=n.revision_id
            LEFT JOIN campus_budget_entry b ON b.school_id=n.school_id AND b.revision_id=n.revision_id AND b.phase=1
            """+FILTER+" ORDER BY n.created_at DESC,n.id DESC",scope(actor),(rs,i)->rs.getBoolean(12)
            ? new Notice(rs.getLong(1),rs.getLong(2),rs.getString(3),"财务复核跟进","二审后有新的识别结果，请在报账详情核对并记录处理措施。",
                "pending",rs.getTimestamp(6).toInstant().toString(),rs.getObject(7)!=null)
            :message(rs.getLong(1),rs.getLong(2),rs.getString(3),rs.getInt(10),
            rs.getString(4),rs.getInt(5),rs.getTimestamp(6).toInstant().toString(),rs.getObject(7)!=null,
            !"in_review".equals(rs.getString(8)) || rs.getInt(9)!=rs.getInt(5) || rs.getBoolean("handled"),
            rs.getObject(11,Boolean.class),rs.getInt("next_stage")));
    }
    long unread(Account actor) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM campus_notification n "+FILTER+" AND n.read_at IS NULL",scope(actor),Long.class);
    }
    void readAll(Account actor) {
        jdbc.update("UPDATE campus_notification n SET read_at=CURRENT_TIMESTAMP(3) "+FILTER+" AND n.read_at IS NULL",scope(actor));
    }
    ClaimAccess.Claim open(Account actor,long id) {
        var args=scope(actor); args.put("notice",id);
        var revision=jdbc.queryForList("SELECT n.revision_id FROM campus_notification n "+FILTER+" AND n.id=:notice",args,Long.class)
            .stream().findFirst().orElseThrow(OfficeError::forbidden);
        var claim=access.get(actor,revision);
        jdbc.update("""
            UPDATE campus_notification SET read_at=CURRENT_TIMESTAMP(3)
            WHERE school_id=1 AND recipient_id=:uid AND id=:notice AND read_at IS NULL
            """,args);
        return claim;
    }
}
