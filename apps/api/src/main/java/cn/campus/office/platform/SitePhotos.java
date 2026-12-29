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
    }
    static void ensureNotFood(OfficeStore store,long file) {
        if(store.count("SELECT COUNT(*) FROM campus_food_file WHERE school_id=1 AND upload_id=?",file)>0)
            throw conflict("照片已用于食安记录，请另行上传");
    }
}
