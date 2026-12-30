package cn.campus.office.platform;

import java.util.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.ArchiveEvidence.*;
import static org.junit.jupiter.api.Assertions.*;

class ArchiveEvidenceTest {
    private final ObjectMapper json=new ObjectMapper();
    private final ClaimAccess.ArchiveKey claim=new ClaimAccess.ArchiveKey(3,"BX-3",2,10025,"DA-3","2026-06-02");
    private final ClaimAccess.Claim original=new ClaimAccess.Claim(3,"BX-3",2,1,"赵老师","教研组","procurement",
        10025,"<script>bad()</script>","教材 & 耗材","archived",2,"2026-06-01","2026-06-02","DA-3",false,false,
        List.of(new ClaimAccess.Attachment(7,"../../原件.pdf",12,"voucher","凭证")),
        List.of(new ClaimAccess.RecordItem(2,1,"approved","核实","黄老师","2026-06-02","primary")),
        4,"制度四",null,null,new ClaimAccess.Flow("两级",1,1,List.of()));
    private final Part file=new Part(1,"original",7,0,12,"a".repeat(64),"../../原件.pdf","application/pdf");
    private final Part review=new Part(2,"reviews",0,0,100,"b".repeat(64),"reviews.json","application/json");
    private final Manifest manifest=new Manifest(1,3,"DA-3","旧校名",json.convertValue(original,ArchiveEvidence.OBJECT),11,List.of(file,review));
    private Stored row(Part part) { return new Stored(part.no(),part.size(),part.sha256(),part.sha256()); }

    @Test void verifiedAtApprovalAndAfterACompatibleUpgrade() {
        var raw=json.writeValueAsBytes(manifest);
        var reloaded=json.readValue(raw,Manifest.class);
        // Future field names and live display names must not silently replace v1 content.
        assertEquals("旧校名",reloaded.school());
        assertEquals("制度四",reloaded.claim().get("policyName"));
        ArchiveEvidence.verify(reloaded,claim,List.of(row(file),row(review)));
        String before=ArchiveEvidence.hash(raw);
        raw[0]^=1;
        assertNotEquals(before,ArchiveEvidence.hash(raw));
    }
    @Test void missingReorderedAndRehashedReplacementsFailClosed() {
        var bad=new Stored(1,12,"e".repeat(64),"e".repeat(64));
        for(var rows:List.of(List.of(row(file)),List.of(row(review),row(file)),List.of(bad,row(review)),
                List.of(new Stored(1,12,file.sha256(),"f".repeat(64)),row(review)))) {
            assertThrows(Damaged.class,()->ArchiveEvidence.verify(manifest,claim,rows));
        }
        var other=new Manifest(1,4,"DA-3",manifest.school(),manifest.claim(),11,manifest.parts());
        assertThrows(Damaged.class,()->ArchiveEvidence.verify(other,claim,List.of(row(file),row(review))));
        var omitted=new Part(1,"reviews",0,0,100,review.sha256(),"reviews.json","application/json");
        var missing=new Manifest(1,3,"DA-3",manifest.school(),manifest.claim(),11,List.of(omitted));
        assertThrows(Damaged.class,()->ArchiveEvidence.verify(missing,claim,List.of(row(omitted))));
    }
    @Test void portableViewUsesOnlyNumberedPathsAndEscapesUntrustedContent() {
        var seal=new Seal(new byte[0],"f".repeat(64),manifest);
        var app=new ArchiveLinks.Appendix(3,seal.sha256(),"now",List.of(),List.of());
        var html=new String(ArchivePackage.index(seal,Map.of(),app),UTF_8);
        assertTrue(html.contains("href=\"originals/7.pdf\""));
        assertTrue(html.contains("¥100.25"));
        assertTrue(html.contains("&lt;script&gt;"));
        assertFalse(html.contains("<script>"));
        assertFalse(html.contains("href=\".."));
        assertTrue(html.contains("旧校名"));
    }
}
