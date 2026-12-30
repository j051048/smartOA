package cn.campus.office.platform;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

/** Only records transfers confirmed outside the OA. No bank credentials or outbound transfer interface. */
@RestController @Profile("local")
@RequestMapping("/api/v1/payments")
@Transactional(isolation=Isolation.READ_COMMITTED)
class PaymentsApi {
    private final OfficeStore store;
    private final PaymentBook book;
    private final PaymentService service;
    PaymentsApi(OfficeStore store,PaymentBook book,PaymentService service) {
        this.store=store; this.book=book; this.service=service;
    }
    record Result(long id) {}
    private Account actor(Ticket ticket,boolean exclusive) {
        var user=store.writing(ticket.token(),exclusive);
        if(!user.has("finance") && !user.has("school_leader")) throw forbidden();
        SchoolModules.current(store).require("budgets");
        return user;
    }

    @GetMapping @Transactional(isolation=Isolation.REPEATABLE_READ)
    public PaymentBook.Center read(@AuthenticationPrincipal Ticket ticket) {
        return book.center(actor(ticket,false));
    }
    @PostMapping("/batches")
    public Result create(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        return new Result(service.create(actor(ticket,true),new Fields(data)));
    }
    @PostMapping("/batches/{id}/decision")
    public Result decision(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> data) {
        service.decide(actor(ticket,false),id,new Fields(data));
        return new Result(id);
    }
    @PostMapping("/items/{id}/{action:register|post|reverse|review}")
    public Result process(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@PathVariable String action,
                          @RequestBody Map<String,Object> data) {
        var user=actor(ticket,false);
        var f=new Fields(data);
        var context=service.action(user,id,f.id("version"));
        switch(action) {
            case "register" -> service.register(context,f);
            case "post" -> service.post(context,f);
            case "reverse" -> service.reverse(context,f);
            case "review" -> service.review(context,f);
            default -> throw missing();
        }
        return new Result(id);
    }
    @PostMapping(path="/items/{id}/receipt",consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    public Result attach(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestParam("version") long version,
                         @RequestParam("file") MultipartFile file) {
        var context=service.action(actor(ticket,false),id,version);
        try { service.receipt(context,file.getOriginalFilename(),file.getBytes()); }
        catch(IOException e) { throw invalid("回单读取失败，请重新选择"); }
        return new Result(id);
    }
    private static ResponseEntity<byte[]> download(String filename,String mime,byte[] data) {
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(mime)).cacheControl(CacheControl.noStore())
            .header(HttpHeaders.CONTENT_DISPOSITION,ContentDisposition.attachment().filename(filename,StandardCharsets.UTF_8).build().toString())
            .header("X-Content-Type-Options","nosniff").body(data);
    }
    @GetMapping("/items/{id}/receipt")
    public ResponseEntity<byte[]> receipt(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var user=actor(ticket,false);
        var item=service.parent(user,id,false).line(id).item();
        if(!item.canDownload()) throw missing();
        byte[] bytes=store.db.queryForObject("""
            SELECT IF(content_sha256=UNHEX(SHA2(payload,256)),payload,NULL) FROM campus_pay_receipt WHERE school_id=1 AND item_id=?
            """,byte[].class,id);
        if(bytes==null) throw conflict("回单内容与上传时不一致");
        store.audit(user.id(),"pay_download",id);
        return download(item.receiptName(),AttachmentsApi.mediaType(item.receiptName(),bytes),bytes);
    }
    @GetMapping("/export") @Transactional(isolation=Isolation.REPEATABLE_READ)
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal Ticket ticket) {
        var user=actor(ticket,false);
        if(!user.has("finance")) throw forbidden();
        byte[] bytes=PaymentLedger.export(book.center(user));
        store.audit(user.id(),"pay_export",OfficeStore.SCHOOL);
        return download("付款凭证与四方对账.xlsx","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",bytes);
    }
}
