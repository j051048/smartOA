package cn.campus.office.platform;

import java.io.IOException;
import java.util.*;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
@RequestMapping("/api/v1/claims/{id}/archive-evidence")
@Transactional(isolation=Isolation.REPEATABLE_READ)
class ArchiveApi {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final ArchiveEvidence evidence;
    private final ArchiveLinks links;
    private final ObjectMapper mapper;
    ArchiveApi(OfficeStore store,ClaimAccess access,ArchiveEvidence evidence,ArchiveLinks links,ObjectMapper mapper) {
        this.store=store; this.access=access; this.evidence=evidence; this.links=links; this.mapper=mapper;
    }
    record Info(String state,int format,String sha256,long revisionId,String archiveNo,String school,Object claim,
                List<ArchiveEvidence.Part> parts,Object reviews,List<ArchiveLinks.Payment> payments,int followups,
                List<ArchiveLinks.Check> followupDetails,String asOf,ArchiveTrace.Trip travel,ArchiveTrace.Purchase purchase) {}

    private ClaimAccess.ArchiveKey authorize(Ticket ticket,long id,String event) {
        var actor=store.writing(ticket.token(),false);
        var c=access.archive(actor,id,true);
        store.audit(actor.id(),event,id);
        return c;
    }
    private ArchiveEvidence.Seal require(Ticket ticket,long id,String event) {
        var seal=evidence.checked(authorize(ticket,id,event));
        if(seal==null) throw conflict("历史单据没有终审快照，无法下载冻结证据");
        return seal;
    }
    @GetMapping
    public ResponseEntity<Info> inspect(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var c=authorize(ticket,id,"archive_verify");
        var ok=ResponseEntity.ok().cacheControl(CacheControl.noStore());
        try {
            var s=evidence.checked(c);
            if(s!=null) {
                var m=s.manifest();
                var detail=mapper.readValue(evidence.reviews(m),ArchiveEvidence.OBJECT);
                var appendix=links.read(s,ticket.user(),detail);
                return ok.body(new Info("sealed",m.format(),s.sha256(),id,m.archiveNo(),m.school(),m.claim(),m.parts(),
                    detail,appendix.payments(),appendix.followups().size(),appendix.followups(),
                    appendix.asOf(),appendix.travel(),appendix.purchase()));
            }
            return ok.body(empty("legacy",c));
        } catch(ArchiveEvidence.Damaged bad) {
            store.audit(ticket.user().id(),"archive_damaged",id);
            return ok.body(empty("damaged",c));
        }
    }
    private static Info empty(String state,ClaimAccess.ArchiveKey c) {
        return new Info(state,0,"",c.id(),c.archiveNo(),"",null,List.of(),null,List.of(),0,List.of(),"",null,null);
    }
    @GetMapping("/parts/{no}")
    public ResponseEntity<byte[]> part(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@PathVariable int no) {
        var m=require(ticket,id,"archive_part").manifest();
        if(no<1 || no>m.parts().size()) throw missing();
        var p=m.parts().get(no-1);
        if("reviews".equals(p.kind())) throw missing();
        boolean page="page".equals(p.kind());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Content-Type-Options","nosniff")
            .header("Content-Disposition",(page?"inline":"attachment")+"; filename=\"evidence-"+no+"."+ArchivePackage.ext(p.mediaType())+"\"")
            .contentType(page?MediaType.IMAGE_JPEG:MediaType.APPLICATION_OCTET_STREAM).body(evidence.bytes(m,p));
    }
    @GetMapping("/package")
    public void download(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,HttpServletResponse response) throws IOException {
        var s=require(ticket,id,"archive_package");
        var reviews=evidence.reviews(s.manifest());
        var detail=mapper.readValue(reviews,ArchiveEvidence.OBJECT);
        var appendix=links.read(s,ticket.user(),detail);
        byte[] index=ArchivePackage.index(s,detail,appendix);
        response.setHeader("Cache-Control","no-store");
        response.setHeader("X-Content-Type-Options","nosniff");
        response.setHeader("Content-Disposition","attachment; filename=\"archive-"+id+".zip\"");
        response.setContentType("application/zip");
        try(var zip=new ArchivePackage(response.getOutputStream())) {
            zip.put("manifest.json",s.raw());
            zip.put("reviews.json",reviews);
            zip.put("appendix.json",mapper.writeValueAsBytes(appendix));
            zip.put("index.html",index);
            for(var p:s.manifest().parts()) if(!"reviews".equals(p.kind()))
                zip.put(ArchivePackage.path(p),evidence.bytes(s.manifest(),p));
            for(var payment:appendix.payments()) if(payment.hasReceipt()) {
                var data=links.receipt(id,payment);
                zip.put("receipts/"+payment.itemId()+"."+ArchivePackage.ext(AttachmentsApi.mediaType(payment.receiptName(),data)),data);
            }
            if(appendix.travel()!=null) for(var row:appendix.travel().money())
                if(row.file()!=null) zip.put(ArchivePackage.path(row.file()),links.bytes(row.file()));
            if(appendix.purchase()!=null) for(var row:appendix.purchase().credits()) {
                if(row.red()!=null) zip.put(ArchivePackage.path(row.red()),links.bytes(row.red()));
                if(row.replacement()!=null) zip.put(ArchivePackage.path(row.replacement()),links.bytes(row.replacement()));
            }
            zip.finish();
        }
    }
}
