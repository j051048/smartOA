package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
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

    LedgerApi(OfficeStore store,ClaimAccess access) {
        this.store=store;
        this.access=access;
    }

    @PostMapping(value="/api/v1/claims/archive/export",consumes=MediaType.APPLICATION_JSON_VALUE)
    @Transactional
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        if(!actor.has("finance") || actor.has("administrator") || actor.has("super_admin")) throw forbidden();

        var ids=new HashSet<Long>();
        for(var id:new Fields(body).only("ids").list("ids",2000)) {
            if(!ids.add(Fields.positive(id))) throw invalid("请勿重复选择同一张归档单");
        }
        // Keep the archive's order. A stale or inaccessible selection fails as a whole.
        var selected=access.archivedSelection(actor,ids);
        if(selected.size()!=ids.size() || selected.stream().anyMatch(c->!"archived".equals(c.state())
            || c.archiveNo()==null || c.archivedAt()==null)) throw forbidden();

        byte[] workbook=LedgerWorkbook.render(selected);
        store.auditBatch(actor.id(),"archive_export",selected.stream().map(ClaimAccess.Claim::id).toList());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(XLSX)
            .header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename=\"campus-ledger.xlsx\"")
            .body(workbook);
    }
}
