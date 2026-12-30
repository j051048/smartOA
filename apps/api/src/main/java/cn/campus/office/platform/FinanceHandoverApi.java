package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

/** Transfer late results independently of the immutable approver signatures. */
@RestController @Profile("local")
@RequestMapping("/api/v1/admin/approval-center/finance-handover")
class FinanceHandoverApi {
    private final OfficeStore store;
    private final VoucherStore revisions;
    private final FinanceFollowups followups;
    FinanceHandoverApi(OfficeStore store,VoucherStore revisions,FinanceFollowups followups) {
        this.store=store; this.revisions=revisions; this.followups=followups;
    }

    record Person(long id,String name,String username,String unitName) {}
    record Task(long revisionId,String claimNo,int revision,int stage,String state,String signer,
                long ownerId,String owner,boolean available,boolean needsReview,String version,Set<Long> excludedIds) {}
    record Board(List<Task> tasks,List<Person> candidates) {}

    private static boolean eligible(Account a) {
        return AnnouncementRules.eligible(a) && a.has("finance");
    }
    private static String label(Account a) { return a.name()+"（"+a.username()+"）"; }
    // No voucher, amount, opinions, OCR output or source tokens are returned to administrators.
    private List<Task> tasks(Long id,Set<Long> available) {
        return store.db.query("""
            SELECT c.id,c.claim_no,c.revision_no,c.current_stage,IF(ar.revision_id IS NULL,c.state,'archived') AS state,
                   signer.actor_name,w.owner_id,u.display_name,u.staff_code,c.submitter_id,
                   w.change_id,c.lock_version,w.checked_sources,w.notified_sources,w.monitoring,
                   (SELECT GROUP_CONCAT(CONCAT(a.principal_id,',',a.user_id) ORDER BY a.stage,a.slot)
                      FROM campus_flow_assignment a
                      WHERE a.school_id=w.school_id AND a.revision_id=w.revision_id AND a.stage<>2) AS other_steps
            FROM campus_finance_responsibility w
            JOIN campus_claim_revision c ON c.school_id=w.school_id AND c.id=w.revision_id
            JOIN campus_user u ON u.school_id=w.school_id AND u.id=w.owner_id
            JOIN campus_assignment signer ON signer.school_id=w.school_id AND signer.revision_id=w.revision_id AND signer.stage=2 AND signer.slot=0
            LEFT JOIN campus_archive ar ON ar.school_id=w.school_id AND ar.revision_id=w.revision_id
            WHERE w.school_id=1 AND (w.monitoring OR w.notified_sources IS NOT NULL)
            """+(id==null?"":" AND w.revision_id=?")+" ORDER BY c.id DESC",(r,n)->{
                long owner=r.getLong("owner_id");
                Set<Long> excluded=new LinkedHashSet<>();
                excluded.add(owner);
                excluded.add(r.getLong("submitter_id"));
                for(String value:r.getString("other_steps").split(",")) excluded.add(Long.valueOf(value));
                boolean active=available.contains(owner);
                String key=r.getLong("id")+"/"+r.getLong("change_id")+"/"+r.getLong("lock_version")
                    +"/"+r.getString("checked_sources")+"/"+r.getString("notified_sources")+"/"+r.getBoolean("monitoring")
                    +"/"+active+"/"+excluded;
                String version=Base64.getUrlEncoder().withoutPadding().encodeToString(OfficeStore.digest(key.getBytes(StandardCharsets.UTF_8)));
                return new Task(r.getLong("id"),r.getString("claim_no"),r.getInt("revision_no"),r.getInt("current_stage"),
                    r.getString("state"),r.getString("actor_name"),owner,r.getString("display_name")+"（"+r.getString("staff_code")+"）",
                    active,r.getString("notified_sources")!=null,version,excluded);
            },id==null?new Object[0]:new Object[]{id});
    }
    private Board board() {
        var people=store.approvers().stream().filter(FinanceHandoverApi::eligible)
            .map(a->new Person(a.id(),a.name(),a.username(),a.unitName())).toList();
        var rows=tasks(null,people.stream().map(Person::id).collect(Collectors.toSet()));
        rows.sort(Comparator.comparing(Task::available).thenComparing(t->!t.needsReview()));
        return new Board(rows,people);
    }
    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Board get(@AuthenticationPrincipal Ticket ticket) {
        if(!ticket.user().has("super_admin")) throw forbidden();
        return board();
    }

    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Board handover(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var admin=store.writing(ticket.token(),true);
        if(!admin.has("super_admin")) throw forbidden();
        var f=new Fields(body).only("revisionId","version","toId","reason");
        long id=f.id("revisionId"), to=f.id("toId");
        String version=f.text("version",43),reason=f.text("reason",200);
        revisions.lock(id);
        var w=followups.find(id);
        if(w==null) throw conflict("本版没有二审跟进任务");
        var previous=store.user(w.reviewer());
        var task=tasks(id,eligible(previous)?Set.of(previous.id()):Set.of()).stream()
            .filter(t->version.equals(t.version())).findFirst()
            .orElseThrow(()->conflict("任务已处理或发生变化，请刷新后再交接"));
        if(task.excludedIds().contains(to)) throw conflict("不能交给当前负责人、申请人或其他审批节点人员");
        var target=store.accounts(to).stream().filter(FinanceHandoverApi::eligible).findFirst()
            .orElseThrow(()->invalid("请选用在岗且已授权的财务人员"));
        var state=followups.sources(id,true);
        if(!w.changed(state) && !state.waiting()) throw conflict("识别已结束且无需跟进，请刷新");
        long event=ApprovalRouting.record(store,admin,"财务风险交接",task.claimNo()+" 第 "+task.revision()+" 版 · "
            +label(previous)+" → "+label(target),reason,"finance",id);
        store.db.update("""
            INSERT INTO campus_finance_handover(history_id,school_id,revision_id,from_id,to_id)
            VALUES(?,1,?,?,?)
            """,event,id,previous.id(),to);
        followups.redirect(id,state);
        store.audit(admin.id(),"finance_handover",id);
        return board();
    }
}
