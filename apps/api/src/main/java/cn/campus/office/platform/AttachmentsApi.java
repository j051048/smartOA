package cn.campus.office.platform;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@Profile("local")
@RestController
@RequestMapping("/api/v1/attachments")
class AttachmentsApi {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final RepairOrders repairs;
    private final FoodService food;
    AttachmentsApi(OfficeStore store,ClaimAccess access,RepairOrders repairs,FoodService food) {
        this.food=food;
        this.store=store; this.access=access; this.repairs=repairs;
    }

    static String mediaType(String filename,byte[] data) {
        if(data.length<12 || data.length>5*1024*1024 || filename==null || filename.length()>180 ||
            filename.matches(".*[\\\\/:*?\"<>|].*") || filename.chars().anyMatch(Character::isISOControl))
            throw invalid("请上传有效的 PDF、JPG 或 PNG 文件，限 5 MB");
        String name=filename.toLowerCase(Locale.ROOT);
        int end=data.length;
        if(name.endsWith(".pdf") && new String(data,0,5,StandardCharsets.US_ASCII).equals("%PDF-")
            && new String(data,Math.max(0,end-1024),Math.min(end,1024),StandardCharsets.ISO_8859_1).stripTrailing().endsWith("%%EOF"))
            return "application/pdf";
        if((name.endsWith(".jpg") || name.endsWith(".jpeg")) && data[0]==-1 && data[1]==-40 && data[2]==-1
            && data[end-2]==-1 && data[end-1]==-39) return "image/jpeg";
        if(name.endsWith(".png") && Arrays.equals(Arrays.copyOf(data,8),new byte[]{-119,80,78,71,13,10,26,10})
            && new String(data,end-8,4,StandardCharsets.US_ASCII).equals("IEND")) return "image/png";
        throw invalid("附件格式与文件内容不符或文件不完整");
    }
    @PostMapping(consumes=MediaType.MULTIPART_FORM_DATA_VALUE) @Transactional
    public Object upload(@AuthenticationPrincipal Ticket ticket,@RequestParam("file") MultipartFile file) {
        var actor=store.writing(ticket.token(),false);
        if(!AnnouncementRules.eligible(actor) && !AnnouncementRules.canManage(actor) && !FoodFlow.member(actor) && !(actor.repairWorker() && repairs.canUpload(actor))) throw forbidden();
        byte[] data;
        try { data=file.getBytes(); }
        catch(IOException error) { throw invalid("附件读取失败，请重新选择"); }
        var name=file.getOriginalFilename();
        var type=mediaType(name,data);
        if(actor.repairWorker() && !type.startsWith("image/")) throw invalid("维修现场材料仅支持 JPG 或 PNG");
        if(!AnnouncementRules.eligible(actor) && !AnnouncementRules.canManage(actor) && !type.startsWith("image/")) throw invalid("现场照片仅支持 JPG 或 PNG");
        var db=store.db;
        db.update("""
            INSERT INTO campus_upload(school_id,owner_id,object_key,file_name,media_type,file_size,content_sha256,payload)
            VALUES(1,?,?,?,?,?,?,?)
            """,actor.id(),UUID.randomUUID().toString(),name,type,data.length,OfficeStore.digest(data),data);
        long id=store.insertedId();
        store.audit(actor.id(),"upload",id);
        return Map.of("id",id,"name",name,"size",data.length);
    }
    private record FileInfo(String key,String name,String type,long owner,byte[] hash,boolean repair,boolean food,boolean meal) {}
    @GetMapping("/{id}") @Transactional
    public ResponseEntity<byte[]> download(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var actor=store.writing(ticket.token(),false);
        var info=store.db.query("""
            SELECT u.object_key,u.file_name,u.media_type,u.owner_id,u.content_sha256,f.repair_id IS NOT NULL,s.event_id IS NOT NULL,
              m.shift_id IS NOT NULL
            FROM campus_upload u LEFT JOIN campus_repair_file f ON f.school_id=u.school_id AND f.upload_id=u.id
            LEFT JOIN campus_food_file s ON s.school_id=u.school_id AND s.upload_id=u.id
            LEFT JOIN campus_meal_file m ON m.school_id=u.school_id AND m.upload_id=u.id
            WHERE u.school_id=1 AND u.id=?
            """,(rs,n)->new FileInfo(rs.getString(1),rs.getString(2),rs.getString(3),rs.getLong(4),rs.getBytes(5),
                rs.getBoolean(6),rs.getBoolean(7),rs.getBoolean(8)),id)
            .stream().findFirst().orElseThrow(OfficeError::forbidden);
        // Grant access to a bound photo through its current work order or the linked claim.
        // A former provider who later becomes a teacher must not regain it by upload ownership.
        var linked=store.db.queryForList("""
            SELECT f.leave_id FROM campus_leave_file f JOIN campus_leave l ON l.school_id=f.school_id AND l.id=f.leave_id
            WHERE f.school_id=1 AND f.upload_id=? AND (f.revision_no=l.revision_no OR l.owner_id=?)
            ORDER BY f.revision_no DESC LIMIT 1
            """,Long.class,id,actor.id());
        var office=OfficeFiles.allowed(store,actor,id);
        if(office!=null) {
            if(!office) throw forbidden();
        } else if(!linked.isEmpty()) {
            LeaveService.find(store.db,linked.getFirst(),false).filter(item->item.allowed(actor)).orElseThrow(OfficeError::forbidden);
        } else if(info.meal) {
            if(!FoodFlow.member(actor) || actor.id()!=info.owner) throw forbidden();
        } else if(info.food) {
            if(!food.mayDownload(actor,id)) throw forbidden();
        } else {
            boolean allowed=info.repair?repairs.mayDownload(actor,id):info.owner==actor.id() &&
                (actor.has("teacher") || ((AnnouncementRules.canManage(actor) || AnnouncementRules.eligible(actor)) &&
                    OfficeFiles.unbound(store,id,info.key,0)));
            if(!allowed && !TravelCash.mayDownload(store,actor,id) && !PurchaseBook.mayDownload(store,actor,id) &&
                (actor.repairWorker() || !access.mayDownload(actor,info.key))) throw forbidden();
        }
        byte[] data=store.db.queryForObject("SELECT payload FROM campus_upload WHERE school_id=1 AND id=?",byte[].class,id);
        if(!Arrays.equals(info.hash,OfficeStore.digest(data))) throw conflict("文件校验未通过");
        store.audit(actor.id(),"download",id);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.parseMediaType(info.type))
            .header("Content-Security-Policy","sandbox; default-src 'none'")
            .header(HttpHeaders.CONTENT_DISPOSITION,ContentDisposition.attachment().filename(info.name,StandardCharsets.UTF_8).build().toString())
            .body(data);
    }
}
