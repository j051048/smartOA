package cn.campus.office.platform;

import java.util.*;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

/** One physical upload can be bound to only one business record. */
enum OfficeFiles {
    NOTICE("announcement_id"), MEETING("meeting_id"), MINUTES("minutes_id"), FEEDBACK("task_id");
    private final String column;
    OfficeFiles(String column) { this.column=column; }
    record File(long id,String name,int size) {}

    static List<Long> ids(Map<String,Object> input) {
        if(!input.containsKey("attachmentIds")) return List.of();
        if(!(input.get("attachmentIds") instanceof List<?> list) || list.size()>5)
            throw invalid("每次最多可上传 5 份附件");
        var ids=list.stream().map(Fields::positive).toList();
        if(new HashSet<>(ids).size()!=ids.size()) throw invalid("请移除重复附件");
        return ids;
    }
    static void lock(OfficeStore store,long owner,long file,long id) {
        var key=store.db.queryForList("SELECT object_key FROM campus_upload WHERE school_id=1 AND owner_id=? AND id=? FOR UPDATE",
            String.class,owner,file).stream().findFirst().orElseThrow(OfficeError::forbidden);
        if(!unbound(store,file,key,id)) throw conflict("该文件已关联其他事项，请单独上传附件");
    }
    static boolean unbound(OfficeStore store,long file,String key,long oldLeave) {
        return store.count("""
            SELECT EXISTS(SELECT 1 FROM campus_leave_file WHERE school_id=1 AND upload_id=? AND leave_id<>?) OR
                EXISTS(SELECT 1 FROM campus_office_file WHERE upload_id=?) OR
                EXISTS(SELECT 1 FROM campus_attachment WHERE school_id=1 AND object_key=?) OR
                EXISTS(SELECT 1 FROM campus_claim_draft_file WHERE upload_id=?) OR
                EXISTS(SELECT 1 FROM campus_repair_file WHERE upload_id=?) OR
                EXISTS(SELECT 1 FROM campus_food_file WHERE upload_id=?) OR
                EXISTS(SELECT 1 FROM campus_meal_file WHERE upload_id=?) OR
                EXISTS(SELECT 1 FROM campus_material_preview WHERE upload_id=?) OR
                EXISTS(SELECT 1 FROM campus_purchase_event WHERE upload_id=?) OR
                EXISTS(SELECT 1 FROM campus_purchase WHERE contract_id=?) OR
                EXISTS(SELECT 1 FROM campus_purchase_paper WHERE upload_id=?) OR
                EXISTS(SELECT 1 FROM campus_travel_money WHERE upload_id=?) OR
                EXISTS(SELECT 1 FROM campus_purchase_batch WHERE receipt_id=?)
            """,file,oldLeave,file,key,file,file,file,file,file,file,file,file,file,file)==0;
    }

    void bind(OfficeStore store,long owner,long id,Integer version,List<Long> files) {
        for(long file:new TreeSet<>(files)) lock(store,owner,file,0);
        int position=0;
        for(long file:files) store.db.update("INSERT INTO campus_office_file(school_id,upload_id,"+column+
            ",version_no,position_no) VALUES(1,?,?,?,?)",file,id,version,++position);
    }
    private static final String SELECT="""
        SELECT u.id,u.file_name,u.file_size,f.version_no FROM campus_office_file f
        JOIN campus_upload u ON u.school_id=f.school_id AND u.id=f.upload_id WHERE f.school_id=1 AND f.
        """.stripTrailing();
    List<File> list(OfficeStore store,long id) {
        return store.db.query(SELECT+column+"=? ORDER BY f.position_no",
            (r,n)->new File(r.getLong(1),r.getString(2),r.getInt(3)),id);
    }
    static Map<Integer,List<File>> proofs(OfficeStore store,long task,int from) {
        var map=new HashMap<Integer,List<File>>();
        store.db.query(SELECT+"task_id=? AND f.version_no>=? ORDER BY f.position_no",r->{
            map.computeIfAbsent(r.getInt(4),v->new ArrayList<>()).add(new File(r.getLong(1),r.getString(2),r.getInt(3)));
        },task,from);
        return map;
    }

    // null denotes an upload outside this module. Never fall back to owner access for a bound file.
    static Boolean allowed(OfficeStore store,Account actor,long file) {
        return store.db.query("""
            SELECT a.publisher_id,m.publisher_id,t.assignee_id,t.assigned_version,f.version_no,
              receipt.first_read_at IS NOT NULL,att.user_id IS NOT NULL
            FROM campus_office_file f
            LEFT JOIN campus_announcement a ON a.school_id=f.school_id AND a.id=f.announcement_id
            LEFT JOIN campus_announcement_receipt receipt ON receipt.school_id=f.school_id
              AND receipt.announcement_id=a.id AND receipt.recipient_id=?
            LEFT JOIN campus_meeting_task t ON t.school_id=f.school_id AND t.id=f.task_id
            LEFT JOIN campus_meeting m ON m.school_id=f.school_id AND m.id=COALESCE(f.meeting_id,f.minutes_id,t.meeting_id)
            LEFT JOIN campus_meeting_attendee att ON att.school_id=f.school_id AND att.meeting_id=m.id AND att.user_id=?
            WHERE f.school_id=1 AND f.upload_id=?
            """,(r,n)->{
                if(AnnouncementRules.canManage(actor)) return actor.id()==r.getLong(1) || actor.id()==r.getLong(2);
                if(!AnnouncementRules.eligible(actor)) return false;
                if(r.getLong(3)!=0) return r.getLong(3)==actor.id() && r.getInt(5)>=r.getInt(4);
                return r.getBoolean(6) || r.getBoolean(7);
            },actor.id(),actor.id(),file).stream().findFirst().orElse(null);
    }
}
