package cn.campus.office.platform;

import java.time.LocalDateTime;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;
import static cn.campus.office.platform.OfficeError.conflict;

@Service @Profile("local")
class MaintenanceJobs {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final int days;
    private final boolean enabled;
    MaintenanceJobs(OfficeStore store,@Value("${CAMPUS_MAINTENANCE_DAYS:30}") int days,
                    @Value("${CAMPUS_MAINTENANCE_PURGE:false}") String purge) {
        if(days<1 || days>3650) throw new IllegalArgumentException("CAMPUS_MAINTENANCE_DAYS must be 1..3650");
        if(!"true".equals(purge) && !"false".equals(purge))
            throw new IllegalArgumentException("CAMPUS_MAINTENANCE_PURGE must be true or false");
        this.store=store; this.db=store.db; this.days=days; this.enabled="true".equals(purge);
    }

    private static final String DUE="""
        FROM campus_booking WHERE school_id=1
        AND ((state='approved' AND end_at<=?) OR (state IN ('pending','returned') AND start_at<?))
        """;
    private record Due(long id,int version,String next) {}

    @Scheduled(initialDelay=10000,fixedDelayString="${CAMPUS_MAINTENANCE_BOOKING_SCAN_MS:60000}")
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public void syncBookings() {
        var now=LeaveFlow.now();
        // An approval, relocation or cancellation holding the row wins this pass.
        var due=db.query("SELECT id,version_no,state,venue_id,start_at,end_at,people "+DUE+
            " ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED",
            (r,n)->new Due(r.getLong(1),r.getInt(2),VenueRules.state(r.getString(3),VenueService.slot(r),now)),now,now);
        for(var row:due) {
            boolean completed="completed".equals(row.next);
            if(!completed && !"expired".equals(row.next)) continue;
            if(db.update("UPDATE campus_booking SET state=?,version_no=version_no+1 WHERE school_id=1 AND id=? AND version_no=?",
                    row.next,row.id,row.version)!=1) throw conflict("预约更新冲突，请重试");
            db.update("""
                INSERT INTO campus_booking_event(school_id,booking_id,version_no,event_action,actor_id,actor_name,note)
                VALUES(1,?,?,?,NULL,'系统',?)
                """,row.id,row.version+1,completed?"complete":"expire",
                    completed?"预约使用时段结束":"开始时间已过，预约未获批准");
        }
    }

    // Upload ids are global. Submitted revisions, including returned ones, bind by object key.
    // A single protected preview protects the whole upload and all sibling previews.
    private static final String CANDIDATES="""
        FROM campus_upload u WHERE u.school_id=1 AND u.created_at<?
        AND NOT EXISTS (SELECT 1 FROM campus_attachment a WHERE a.school_id=u.school_id AND a.object_key=u.object_key)
        AND NOT EXISTS (SELECT 1 FROM campus_claim_draft_file f WHERE f.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_repair_file f WHERE f.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_food_file f WHERE f.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_meal_file f WHERE f.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_leave_file f WHERE f.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_travel_money m WHERE m.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_purchase_paper f WHERE f.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_office_file f WHERE f.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_purchase p WHERE p.contract_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_purchase_event e WHERE e.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_purchase_invoice i WHERE i.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_purchase_batch b WHERE b.receipt_id=u.id)
        AND NOT EXISTS (
          SELECT 1 FROM campus_material_preview p WHERE p.upload_id=u.id AND (
            p.school_id<>u.school_id OR p.owner_id<>u.owner_id OR p.content_sha256<>u.content_sha256
            OR p.state NOT IN ('ready','failed') OR p.updated_at>=? OR p.created_at>=?
            OR p.edit_version<>0 OR p.effective_json IS NOT NULL
            OR EXISTS (SELECT 1 FROM campus_material_preview_edit e WHERE e.school_id=p.school_id AND e.task_id=p.id)
            OR EXISTS (SELECT 1 FROM campus_material_preview_link l WHERE l.school_id=p.school_id AND l.task_id=p.id)
            OR EXISTS (SELECT 1 FROM campus_agent_run r WHERE r.school_id=p.school_id AND r.preview_id=p.id)
            OR EXISTS (SELECT 1 FROM campus_purchase c WHERE c.school_id=p.school_id AND c.contract_preview=p.id)
            OR EXISTS (SELECT 1 FROM campus_purchase_invoice i WHERE i.school_id=p.school_id AND i.preview_id=p.id)
            OR EXISTS (SELECT 1 FROM campus_purchase_batch b WHERE b.school_id=p.school_id AND b.receipt_preview=p.id)
          ))
        """;
    private static final String SESSIONS=" FROM campus_session WHERE school_id=1 AND expires_at<?";
    private record Counts(long uploads,long bytes,long previews,long sessions) {}
    record Run(boolean automatic,boolean dryRun,long uploads,long bytes,long previews,long sessions,String createdAt) {}
    record Report(int retentionDays,boolean purgeEnabled,long uploads,long bytes,long previews,long sessions,long bookings,Run last) {}

    private LocalDateTime cutoff() {
        return db.queryForObject("SELECT TIMESTAMPADD(DAY,?,UTC_TIMESTAMP(3))",LocalDateTime.class,-days);
    }
    private Counts preview(LocalDateTime cutoff) {
        long sessions=store.count("SELECT COUNT(*)"+SESSIONS,cutoff);
        return db.queryForObject("""
            SELECT COUNT(*),COALESCE(SUM(u.file_size),0),
              COALESCE(SUM((SELECT COUNT(*) FROM campus_material_preview p WHERE p.upload_id=u.id)),0)
            """+CANDIDATES,(r,n)->new Counts(r.getLong(1),r.getLong(2),r.getLong(3),sessions),cutoff,cutoff,cutoff);
    }
    Report report() {
        var last=db.query("""
            SELECT actor_id IS NULL,dry_run,uploads,file_bytes,previews,sessions,created_at
            FROM campus_maintenance_run WHERE school_id=1 ORDER BY id DESC LIMIT 1
            """,(r,n)->new Run(r.getBoolean(1),r.getBoolean(2),r.getLong(3),r.getLong(4),r.getLong(5),
                r.getLong(6),r.getTimestamp(7).toInstant().toString())).stream().findFirst().orElse(null);
        var counts=preview(cutoff());
        var now=LeaveFlow.now();
        return new Report(days,enabled,counts.uploads,counts.bytes,counts.previews,counts.sessions,
            store.count("SELECT COUNT(*) "+DUE,now,now),last);
    }

    private record Upload(long id,long bytes) {}
    // The school write lock excludes every claim/draft writer, even before an attachment FK exists.
    // Pick a fresh, bounded batch under lock. No ids or counts are trusted from an earlier preview.
    private Counts purge(LocalDateTime cutoff) {
        var files=db.query("SELECT u.id,u.file_size "+CANDIDATES+" ORDER BY u.id LIMIT 100 FOR UPDATE",
            (r,n)->new Upload(r.getLong(1),r.getLong(2)),cutoff,cutoff,cutoff);
        int previews=0;
        if(!files.isEmpty()) {
            var ids=files.stream().map(Upload::id).toArray();
            String marks=String.join(",",Collections.nCopies(ids.length,"?"));
            previews=db.update("DELETE FROM campus_material_preview WHERE school_id=1 AND state IN ('ready','failed')"+
                " AND edit_version=0 AND upload_id IN ("+marks+")",ids);
            if(db.update("DELETE FROM campus_upload WHERE school_id=1 AND id IN ("+marks+")",ids)!=files.size())
                throw conflict("临时文件已更新，请重新试算");
        }
        int sessions=db.update("DELETE"+SESSIONS+" ORDER BY expires_at,token_hash LIMIT 500",cutoff);
        return new Counts(files.size(),files.stream().mapToLong(Upload::bytes).sum(),previews,sessions);
    }
    void clean(Long actor,boolean apply) {
        if(apply && !enabled) throw conflict("学校未开启清理，请先试算并核定保留期");
        var cutoff=cutoff();
        var result=apply?purge(cutoff):preview(cutoff);
        db.update("""
            INSERT INTO campus_maintenance_run(school_id,actor_id,dry_run,retention_days,uploads,file_bytes,previews,sessions)
            VALUES(1,?,?,?,?,?,?,?)
            """,actor,!apply,days,result.uploads,result.bytes,result.previews,result.sessions);
        if(actor!=null) store.audit(actor,apply?"maintenance_apply":"maintenance_preview",store.insertedId());
    }
    @Scheduled(cron="0 15 3 * * *",zone="Asia/Shanghai")
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public void nightly() {
        db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR UPDATE",Long.class);
        if(store.count("""
            SELECT COUNT(*) FROM campus_maintenance_run WHERE school_id=1 AND actor_id IS NULL
              AND created_at>=TIMESTAMPADD(HOUR,-12,UTC_TIMESTAMP(3))
            """)==0) clean(null,enabled);
    }
}
