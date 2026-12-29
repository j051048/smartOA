package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import static cn.campus.office.platform.PreflightEngine.*;
import static org.junit.jupiter.api.Assertions.*;

class PreflightEngineTest {
    private final byte[] digest=OfficeStore.digest(new byte[]{1,2,3});

    private JointReview.Source pairedSource() {
        var origin=new JointReview.Evidence("kind",1,1,List.of(.1,.1,.9,.2),"发票",1);
        return new JointReview.Source("PDFium",1,HexFormat.of().formatHex(digest),
            new JointReview.Fields("invoice",null,false,null,null,null,List.of(origin),List.of()));
    }

    @Test void onlyMatchingEvidenceAndMaterialFamilyCanBePromoted() {
        var capture=new Extraction(VoucherChangesTest.facts("invoice"),null,1,"PDFium",pairedSource());
        assertTrue(capture.valid("invoice",digest));
        assertTrue(capture.valid("voucher",digest));
        assertFalse(capture.valid("contract",digest));
        assertFalse(capture.valid("approval",digest));
        assertFalse(capture.valid("invoice",new byte[32]));
        assertFalse(new Extraction(capture.voucher(),null,2,"PDFium",capture.joint()).valid("voucher",digest));
        assertFalse(new Extraction(capture.voucher(),null,1,"other",null).valid("voucher",digest));
    }

    @Test void contractRequiresCompleteEvidenceAndDoesNotBecomeAVoucher() {
        var checks=ContractReview.CODES.stream()
            .map(code->new ContractReview.Finding(code,code,"manual","待核对","请查原件",List.of())).toList();
        var analysis=new ContractReview.Analysis(null,null,"unknown",null,List.of(),checks);
        var capture=new Extraction(null,analysis,1,"PDFium",null);
        assertTrue(capture.valid("contract",digest));
        assertFalse(capture.valid("voucher",digest));
        assertFalse(new Extraction(VoucherChangesTest.facts("invoice"),analysis,1,"PDFium",null).valid("contract",digest));
        assertFalse(new Extraction(null,analysis,31,"PDFium",null).valid("contract",digest));
    }

    @Test void invalidJointSupplementDoesNotOverwritePrimaryFields() {
        var mapper=new ObjectMapper();
        var parser=new JointWorker(null,mapper);
        var payload=mapper.readTree(mapper.writeValueAsString(Map.of("kind","invoice","joint",pairedSource())));
        assertEquals(pairedSource(),parser.detach(payload,digest));
        assertFalse(payload.has("joint"));
        var bad=mapper.readTree("{\"kind\":\"receipt\",\"joint\":{\"invalid\":true}}");
        assertNull(parser.detach(bad,digest));
        assertFalse(bad.has("joint"));
        assertEquals("receipt",bad.path("kind").asString());
    }

    @Test void changedOriginalIsRejectedBeforeOcrOrDatabaseAccess() {
        var engine=new PreflightEngine(null,null,null);
        var err=assertThrows(Failure.class,()->engine.extract("contract",new byte[]{2,1,3},digest,null));
        assertEquals("source_changed",err.code);
        assertEquals("recognition_failed",new Failure("private content").code);
    }
}
