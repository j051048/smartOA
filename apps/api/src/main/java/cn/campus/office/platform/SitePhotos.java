package cn.campus.office.platform;

import static cn.campus.office.platform.OfficeError.*;

/** Lock the physical upload before binding it to a repair or food event. */
final class SitePhotos {
    private SitePhotos() {}
    static void lock(OfficeStore store,long owner,long file) {
        var key=store.db.queryForList("""
            SELECT object_key FROM campus_upload WHERE school_id=1 AND id=? AND owner_id=?
            AND media_type IN ('image/jpeg','image/png') FOR UPDATE
            """,String.class,file,owner).stream().findFirst().orElseThrow(()->invalid("请选用本人新上传的现场照片"));
        if(store.count("SELECT COUNT(*) FROM campus_attachment WHERE school_id=1 AND object_key=?",key)>0)
            throw conflict("照片已用于报账");
        if(store.count("SELECT COUNT(*) FROM campus_claim_draft_file WHERE upload_id=?",file)>0)
            throw conflict("照片已保存在报账草稿，请另选现场照片");
        ensureNotFood(store,file);
        if(store.count("SELECT COUNT(*) FROM campus_purchase_event WHERE school_id=1 AND upload_id=?",file)>0)
            throw conflict("原件已用于采购，请另选照片");
    }
    static void lockRecord(OfficeStore store,long owner,long file) {
        lock(store,owner,file);
        if(store.count("SELECT COUNT(*) FROM campus_repair_file WHERE school_id=1 AND upload_id=?",file)>0
            || store.count("SELECT COUNT(*) FROM campus_material_preview WHERE school_id=1 AND upload_id=?",file)>0)
            throw conflict("照片已用于其他事项，请重新上传");
    }
    static void ensureNotFood(OfficeStore store,long file) {
        if(store.count("SELECT COUNT(*) FROM campus_travel_money WHERE school_id=1 AND upload_id=?",file)>0)
            throw conflict("该附件已作为差旅回单，请重新上传独立凭证");
        if(store.count("SELECT COUNT(*) FROM campus_purchase_paper WHERE school_id=1 AND upload_id=? AND kind<>'blue'",file)>0)
            throw conflict("该原件已关联红冲或换票");
        if(store.count("SELECT COUNT(*) FROM campus_office_file WHERE school_id=1 AND upload_id=?",file)>0)
            throw conflict("该附件已用于通知或会议");
        if(store.count("SELECT COUNT(*) FROM campus_leave_file WHERE school_id=1 AND upload_id=?",file)>0)
            throw conflict("该材料已用于请假，请另行上传");
        if(store.count("SELECT COUNT(*) FROM campus_food_file WHERE school_id=1 AND upload_id=?",file)>0 ||
            store.count("SELECT COUNT(*) FROM campus_meal_file WHERE school_id=1 AND upload_id=?",file)>0)
            throw conflict("照片已用于食安记录，请另行上传");
    }
}
