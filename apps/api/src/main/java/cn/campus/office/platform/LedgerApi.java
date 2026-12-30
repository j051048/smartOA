package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@RestController
@Profile("local")
class LedgerApi {
    private static final MediaType XLSX=MediaType.parseMediaType(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    private final OfficeStore store;
    private final ClaimAccess access;

    private final ArchiveEvidence evidence;
    LedgerApi(OfficeStore store,ClaimAccess access,ArchiveEvidence evidence) {
        this.evidence=evidence;
        this.store=store;
        this.access=access;
    }

    record Document(String school,Object claim,int evidenceVersion,String sha256) {}

    @PostMapping("/api/v1/claims/{id}/archive-document")
    @Transactional(isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public ResponseEntity<Document> document(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                             @RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        String kind=new Fields(body).only("kind").text("kind",16);
        if(!Set.of("print","annotated").contains(kind)) throw invalid("请选择审批单或标注凭证");
        boolean annotated=kind.equals("annotated");
        var seal=evidence.checked(access.archive(actor,id,annotated));
        if(seal!=null) {
            store.audit(actor.id(),annotated?"archive_evidence":"archive_print",id);
            var m=seal.manifest();
            return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(new Document(m.school(),m.claim(),m.format(),seal.sha256()));
        }
        var c=annotated?access.finance(actor,id):access.get(actor,id);
        var signed=c.records().stream().filter(r->r.revision()==c.revision() && "approved".equals(r.decision()))
            .map(ClaimAccess.RecordItem::stage).toList();
        if(!signed.containsAll(List.of(1,2)) || !signed.equals(c.flow().steps().stream().map(ClaimAccess.FlowStep::stage).toList())
            || c.flow().steps().stream().anyMatch(s->!"approved".equals(s.state()))) throw conflict("本版审批记录不完整，请先核对档案");
        String school=store.db.queryForObject("SELECT name FROM campus_school WHERE id=1",String.class);
        store.audit(actor.id(),annotated?"archive_evidence":"archive_print",id);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(new Document(school,c,0,""));
    }

    @GetMapping("/api/v1/claims/archive/page")
    @Transactional(readOnly=true,isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public ArchiveQuery.Page page(@AuthenticationPrincipal Ticket ticket,@RequestParam Map<String,String> query) {
        return ArchiveQuery.read(new NamedParameterJdbcTemplate(store.db),ticket.user(),query);
    }

    @PostMapping(value="/api/v1/claims/archive/export",consumes=MediaType.APPLICATION_JSON_VALUE)
    @Transactional(isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        if(!actor.has("finance") || actor.has("administrator") || actor.has("super_admin")) throw forbidden();

        Set<Long> ids=new HashSet<>();
        if(new Fields(body).data().containsKey("filter")){
            new Fields(body).only("filter");
            ids=ArchiveQuery.exportIds(new NamedParameterJdbcTemplate(store.db),actor,body.get("filter"));
        } else for(var id:new Fields(body).only("ids").list("ids",ArchiveQuery.BATCH)) {
            if(!ids.add(Fields.positive(id))) throw invalid("请勿重复选择同一张归档单");
        }
        // Keep the archive's order. A stale or inaccessible selection fails as a whole.
        var selected=access.archivedSelection(actor,ids);
        if(selected.size()!=ids.size() || selected.stream().anyMatch(c->!"archived".equals(c.state())
            || c.archiveNo()==null || c.archivedAt()==null)) throw forbidden();

        byte[] workbook=LedgerWorkbook.render(selected);
        store.auditBatch(actor.id(),"archive_export",selected.stream().map(ClaimAccess.LedgerRow::id).toList());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(XLSX)
            .header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename=\"campus-ledger.xlsx\"")
            .body(workbook);
    }
}
