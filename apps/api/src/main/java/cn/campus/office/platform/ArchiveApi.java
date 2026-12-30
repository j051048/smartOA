package cn.campus.office.platform;

import java.io.IOException;
import java.io.OutputStream;
import java.util.*;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
@RequestMapping("/api/v1/claims/{id}/archive-evidence")
class ArchiveApi {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final ArchiveEvidence evidence;
    private final ArchiveLinks links;
    private final ObjectMapper mapper;
    private final ArchiveDownloads downloads;
    ArchiveApi(OfficeStore store,ClaimAccess access,ArchiveEvidence evidence,ArchiveLinks links,ObjectMapper mapper,
               PlatformTransactionManager manager) {
        this.store=store; this.access=access; this.evidence=evidence; this.links=links; this.mapper=mapper;
        this.downloads=new ArchiveDownloads(manager);
    }
    record Info(String state,int format,String sha256,long revisionId,String archiveNo,String school,Object claim,
                List<ArchiveEvidence.Part> parts,Object reviews,List<ArchiveLinks.Payment> payments,int followups,
                List<ArchiveLinks.Check> followupDetails,String asOf,ArchiveTrace.Trip travel,ArchiveTrace.Purchase purchase) {}

    private record Permission(OfficeStore.Account actor,ClaimAccess.ArchiveKey claim) {}
    private Permission authorize(Ticket ticket,long id,String event) {
        var actor=store.writing(ticket.token(),false);
        var c=access.archive(actor,id,true);
        store.audit(actor.id(),event,id);
        return new Permission(actor,c);
    }
    private ArchiveEvidence.Seal require(Permission permission) {
        var seal=evidence.checked(permission.claim);
        if(seal==null) throw conflict("历史单据没有终审快照，无法下载冻结证据");
        return seal;
    }
    @GetMapping @Transactional(isolation=Isolation.REPEATABLE_READ)
    public ResponseEntity<Info> inspect(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var permission=authorize(ticket,id,"archive_verify");
        var c=permission.claim;
        var ok=ResponseEntity.ok().cacheControl(CacheControl.noStore());
        try {
            var s=evidence.checked(c);
            if(s!=null) {
                var m=s.manifest();
                var detail=mapper.readValue(evidence.reviews(m),ArchiveEvidence.OBJECT);
                var appendix=links.read(s,permission.actor,detail);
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
    @GetMapping("/parts/{no}") @Transactional(isolation=Isolation.REPEATABLE_READ)
    public ResponseEntity<byte[]> part(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@PathVariable int no) {
        var m=require(authorize(ticket,id,"archive_part")).manifest();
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
        if(!ticket.user().has("finance"))throw forbidden();
        downloads.send(out->pack(ticket,id,out),length->{
            response.setHeader("Cache-Control","no-store");
            response.setHeader("X-Content-Type-Options","nosniff");
            response.setHeader("Content-Disposition","attachment; filename=\"archive-"+id+".zip\"");
            response.setContentType("application/zip");
            response.setContentLengthLong(length);
            return response.getOutputStream();
        });
    }
    private void pack(Ticket ticket,long id,OutputStream output) throws IOException {
        var permission=authorize(ticket,id,"archive_package");
        var s=require(permission);
        var reviews=evidence.reviews(s.manifest());
        var detail=mapper.readValue(reviews,ArchiveEvidence.OBJECT);
        var appendix=links.read(s,permission.actor,detail);
        byte[] index=ArchivePackage.index(s,detail,appendix);
        try(var zip=new ArchivePackage(output)) {
            zip.put("manifest.json",s.raw());
            zip.put("reviews.json",reviews);
            zip.put("appendix.json",mapper.writeValueAsBytes(appendix));
            zip.put("index.html",index);
            evidence.writeFiles(s.manifest(),zip);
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
