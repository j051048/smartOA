package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.LeaveFlow.Form;
import cn.campus.office.platform.LeaveService.Request;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class LeavePlans {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final ApprovalRouting routing;
    private final LeaveAttendance attendance;
    LeavePlans(OfficeStore store,ApprovalRouting routing,LeaveAttendance attendance) {
        this.store=store; this.db=store.db; this.routing=routing; this.attendance=attendance;
    }
    record File(long id,String name,int size) {}
    record Step(int stage,String name) {}
    record Signer(int stage,long id,String name) {}
    record Draft(LeaveAttendance.Quote quote,List<Account> people,List<Long> proofs) {}

    List<File> files(long id,int revision) {
        return db.query("""
            SELECT u.id,u.file_name,u.file_size FROM campus_leave_file f JOIN campus_upload u
            ON u.school_id=f.school_id AND u.id=f.upload_id
            WHERE f.school_id=1 AND f.leave_id=? AND f.revision_no=? ORDER BY f.position_no
            """,(r,n)->new File(r.getLong(1),r.getString(2),r.getInt(3)),id,revision);
    }
    List<Step> route(Request item) {
        var steps=db.query("""
            SELECT stage,actor_name FROM campus_leave_step
            WHERE school_id=1 AND leave_id=? AND revision_no=? ORDER BY stage
            """,(r,n)->new Step(r.getInt(1),r.getString(2)),item.id(),item.revision());
        return steps.isEmpty()?List.of(new Step(1,item.approver())):steps;
    }
    static List<Long> ids(Fields f) {
        if(!f.data().containsKey("proofIds")) return List.of();
        if(!(f.data().get("proofIds") instanceof List<?> values) || values.size()>5)
            throw invalid("每张请假单最多上传 5 份证明");
        var ids=values.stream().map(Fields::positive).toList();
        if(new HashSet<>(ids).size()!=ids.size()) throw invalid("请勿重复添加同一份证明");
        return ids;
    }
    Draft prepare(Account owner,Form form,Fields f,Request old) {
        var q=attendance.quote(owner.id(),form.kind(),form.period());
        var estimate=q.estimate();
        if(f.data().containsKey("policyVersion") && f.id("policyVersion")!=estimate.policyVersion())
            throw conflict("请假规则或校历已更新，请重新核算");
        if(!estimate.issue().isEmpty()) throw conflict(estimate.issue());
        var proofs=old!=null && !f.data().containsKey("proofIds")?
            files(old.id(),old.revision()).stream().map(File::id).toList():ids(f);
        if(estimate.proofRequired() && proofs.isEmpty()) throw invalid("请先上传本次请假的证明材料");
        for(long file:proofs) OfficeFiles.lock(store,owner.id(),file,old==null?0:old.id());
        var people=Routing.assign(owner,store.accounts(null),routing.route(owner.unitId()).approvers(),estimate.stages(),Set.of());
        return new Draft(q,people,proofs);
    }
    void freeze(long id,int revision,Draft draft) {
        var estimate=draft.quote.estimate();
        db.update("""
            INSERT INTO campus_leave_plan(school_id,leave_id,revision_no,policy_version,current_stage,planned_minutes,effective_minutes)
            VALUES(1,?,?,?,1,?,?)
            """,id,revision,estimate.policyVersion(),estimate.workMinutes(),estimate.workMinutes());
        int position=0;
        for(long file:draft.proofs) db.update("""
            INSERT INTO campus_leave_file(school_id,leave_id,revision_no,position_no,upload_id) VALUES(1,?,?,?,?)
            """,id,revision,++position,file);
        for(int i=0;i<draft.people.size();i++) {
            var person=draft.people.get(i);
            db.update("""
                INSERT INTO campus_leave_step(school_id,leave_id,revision_no,stage,user_id,actor_name)
                VALUES(1,?,?,?,?,?)
                """,id,revision,estimate.stages().get(i),person.id(),person.name());
        }
        if(!draft.quote.slices().isEmpty()) db.batchUpdate("""
            INSERT INTO campus_leave_work(school_id,leave_id,revision_no,work_date,charge_minutes)
            VALUES(1,?,?,?,?)
            """,draft.quote.slices(),100,(s,day)->{
                s.setLong(1,id); s.setInt(2,revision); s.setObject(3,day.date()); s.setInt(4,day.minutes());
            });
    }
    // The department head also receives the later return report, independently of who gave final approval.
    Signer advance(Request item,Account actor) {
        if(item.workMinutes()==null) return null; // Legacy department-only leave.
        if(db.update("""
            UPDATE campus_leave_step SET signed_by=? WHERE school_id=1 AND leave_id=? AND revision_no=?
            AND stage=? AND signed_by IS NULL
            """,actor.id(),item.id(),item.revision(),item.stage())!=1) throw conflict("审批节点已更新");
        var next=db.query("""
            SELECT stage,user_id,actor_name FROM campus_leave_step WHERE school_id=1 AND leave_id=? AND revision_no=?
            AND (stage=1 OR signed_by IS NULL) ORDER BY (stage=1),stage LIMIT 1
            """,(r,n)->new Signer(r.getInt(1),r.getLong(2),r.getString(3)),item.id(),item.revision()).getFirst();
        if(!Routing.qualified(store.user(next.id),next.stage,item.unit())) throw conflict("下一办理人已变更，请先交接");
        db.update("UPDATE campus_leave_plan SET current_stage=? WHERE school_id=1 AND leave_id=? AND revision_no=?",
            next.stage,item.id(),item.revision());
        db.update("UPDATE campus_leave SET approver_id=?,approver=? WHERE school_id=1 AND id=?",next.id,next.name,item.id());
        return next;
    }
    void close(Request item,LocalDateTime end) {
        if(item.workMinutes()==null) return;
        int effective=db.query("""
            SELECT work_date,charge_minutes FROM campus_leave_work WHERE school_id=1 AND leave_id=? AND revision_no=?
            """,(r,n)->Math.min(r.getInt(2),LeaveHours.workOn(r.getObject(1,LocalDate.class),
                    item.flow().period().start(),end)),item.id(),item.revision())
            .stream().mapToInt(Integer::intValue).sum();
        db.update("UPDATE campus_leave_plan SET effective_minutes=? WHERE school_id=1 AND leave_id=? AND revision_no=?",
            effective,item.id(),item.revision());
    }
}
