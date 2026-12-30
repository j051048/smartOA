package cn.campus.office.platform;

import java.io.ByteArrayInputStream;
import java.util.*;
import java.util.stream.IntStream;
import java.util.zip.ZipInputStream;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.xpath.XPathFactory;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.w3c.dom.Document;
import cn.campus.office.platform.ClaimAccess.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static org.junit.jupiter.api.Assertions.*;

class LedgerTest {
    private final Account finance=PilotTest.person(9,1,"finance");
    private final Ticket ticket=new Ticket("session",finance);
    private Account current=finance;
    private List<Claim> archives=List.of();
    private final List<Long> audited=new ArrayList<>();
    private int reads;

    private final OfficeStore store=new OfficeStore(new JdbcTemplate()) {
        @Override Account writing(String token,boolean directory) {
            assertEquals("session",token);
            assertFalse(directory);
            if(current==null) throw OfficeError.expired();
            return current;
        }
        @Override void auditBatch(long actor,String action,List<Long> targets) {
            assertEquals(current.id(),actor);
            assertEquals("archive_export",action);
            audited.addAll(targets);
        }
    };
    private final LedgerApi api=new LedgerApi(store,new ClaimAccess(store,null) {
        @Override List<LedgerRow> archivedSelection(Account actor,Set<Long> selection) {
            assertSame(current,actor);
            reads++;
            return archives.stream().filter(c->selection.contains(c.id())).map(c->new LedgerRow(c.id(),c.claimNo(),
                c.revision(),c.submitterName(),c.unitName(),c.category(),c.amountCents(),c.title(),c.description(),c.state(),
                c.createdAt(),c.archivedAt(),c.archiveNo(),c.attachments().size(),c.records(),c.budget())).toList();
        }
    },null);

    private static final String TIME="2026-03-31T16:15:30.101Z";
    private static final String OPINION=" =2+2 <核对> & \"退回\" 📝\n补件 ";
    private static Claim claim(long id,long cents,String state) {
        return claim(id,cents,state,null);
    }
    private static Claim claim(long id,long cents,String state,Budgets.Funding budget) {
        var records=new ArrayList<RecordItem>();
        for(int version=1;version<=2;version++) {
            for(int stage=1;stage<=(version==1?2:4);stage++) {
                boolean rejected=version==1 && stage==2;
                records.add(new RecordItem(version,stage,rejected?"rejected":"approved",
                    rejected?OPINION:"已核对","审批人"+stage,TIME,"primary"));
            }
        }
        return new Claim(id,"BX-000"+id,2,1,"张老师","总务处","procurement",cents,"=1+1","<材料>\u000B&发票",
            state,4,TIME,TIME,"DA-000"+id,false,false,
            List.of(new Attachment(5,"凭证.pdf",50,"voucher","报账凭证")),records,1,"试点",budget,null,new ClaimAccess.Flow("默认四级审批",0,0,
                List.of(1,2,3,4).stream().map(i->new ClaimAccess.FlowStep(i,"审批人"+i,"primary","approved","")).toList()));
    }

    private void rejected(int status,Map<String,Object> body) {
        assertEquals(status,assertThrows(OfficeError.class,()->api.export(ticket,body)).status);
        assertTrue(audited.isEmpty());
    }

    @Test void rechecksSessionAndFinanceRoleBeforeReadingArchives() {
        for(String role:List.of("teacher","department_head","school_leader","supervising_leader","administrator","super_admin")) {
            current=PilotTest.person(9,1,role);
            rejected(403,Map.of("ids",List.of(1)));
        }
        current=PilotTest.person(9,1,"finance","administrator");
        rejected(403,Map.of("ids",List.of(1)));
        current=null;
        rejected(401,Map.of("ids",List.of(1)));
        assertEquals(0,reads);
    }

    @Test void requiresOneToTwoThousandDistinctPositiveIntegers() {
        rejected(400,Map.of());
        rejected(400,Map.of("ids",List.of(1),"scope","mine"));
        for(Object ids:List.of("1",List.of(),List.of(1,1L),List.of(0),List.of(-1),List.of("1"),
                List.of(1.0),List.of(true),Arrays.asList(1,null),IntStream.rangeClosed(1,2001).boxed().toList())) {
            rejected(400,Map.of("ids",ids));
        }
        assertEquals(0,reads);
        rejected(403,Map.of("ids",IntStream.rangeClosed(1,2000).boxed().toList()));
        assertEquals(1,reads);
    }

    @Test void malformedExportVolumesFailWithoutReadingOrAuditing() {
        rejected(400,Map.of("filter",Map.of("batch",1,"snapshot",1),"ids",List.of(1)));
        rejected(400,Map.of("filter",Map.of("batch",1)));
        rejected(400,Map.of("filter",Map.of("batch",0,"snapshot",1)));
        rejected(400,Map.of("filter",Map.of("batch",1,"snapshot","123")));
        rejected(400,Map.of("filter",Map.of("batch",1,"snapshot",1,"terms","档案")));
        current=PilotTest.person(9,1,"teacher");
        rejected(403,Map.of("filter",Map.of("batch",1,"snapshot",1)));
        assertEquals(0,reads);
    }

    @Test void mixedSelectionsFailWithoutPartialExportOrAudit() {
        archives=List.of(claim(1,500,"archived"),claim(3,500,"in_review"));
        rejected(403,Map.of("ids",List.of(1,2)));
        rejected(403,Map.of("ids",List.of(1,3)));
    }

    private static Map<String,Document> parts(byte[] workbook) throws Exception {
        var entries=new HashMap<String,Document>();
        var parser=DocumentBuilderFactory.newDefaultInstance().newDocumentBuilder();
        try(var zip=new ZipInputStream(new ByteArrayInputStream(workbook))) {
            for(var part=zip.getNextEntry();part!=null;part=zip.getNextEntry()) {
                entries.put(part.getName(),parser.parse(new ByteArrayInputStream(zip.readAllBytes())));
            }
        }
        return entries;
    }
    private static String value(Document sheet,String expression) throws Exception {
        return XPathFactory.newDefaultInstance().newXPath().evaluate(expression,sheet);
    }

    @Test void twoRevisionsAndSixDecisionsCountAsOneClaim() throws Exception {
        archives=List.of(claim(2,500,"archived"),claim(1,12850,"archived"));
        var response=api.export(ticket,Map.of("ids",List.of(1)));
        assertEquals(List.of(1L),audited);
        assertEquals("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            response.getHeaders().getContentType().toString());
        assertEquals("campus-ledger.xlsx",response.getHeaders().getContentDisposition().getFilename());
        assertEquals("no-store",response.getHeaders().getCacheControl());
        var entries=parts(response.getBody());
        var workbook=entries.get("xl/workbook.xml");
        assertEquals("归档台账",value(workbook,"//sheet[1]/@name"));
        assertEquals("审批明细",value(workbook,"//sheet[2]/@name"));
        assertEquals(2,workbook.getElementsByTagName("sheet").getLength());
        assertFalse(entries.containsKey("xl/worksheets/sheet3.xml"));
        assertEquals("0",value(entries.get("[Content_Types].xml"),"count(//Override[@PartName='/xl/worksheets/sheet3.xml'])"));
        assertEquals("0",value(entries.get("xl/_rels/workbook.xml.rels"),"count(//Relationship[@Target='worksheets/sheet3.xml'])"));
        var ledger=entries.get("xl/worksheets/sheet1.xml");
        var history=entries.get("xl/worksheets/sheet2.xml");
        for(var sheet:List.of(ledger,history)) {
            assertEquals("A2",value(sheet,"//pane[@state='frozen']/@topLeftCell"));
            assertEquals(0,sheet.getElementsByTagName("f").getLength());
        }
        assertEquals("A1:L3",value(ledger,"//dimension/@ref"));
        assertEquals("A1:L2",value(ledger,"//autoFilter/@ref"));
        assertEquals("DA-0001",value(ledger,"//c[@r='A2']"));
        assertEquals("inlineStr",value(ledger,"//c[@r='B2']/@t"));
        assertEquals("n",value(ledger,"//c[@r='G2']/@t"));
        assertEquals("128.50",value(ledger,"//c[@r='G2']/v"));
        assertEquals("合计",value(ledger,"//c[@r='A3']"));
        assertEquals("128.50",value(ledger,"//c[@r='G3']/v"));
        assertEquals("=1+1",value(ledger,"//c[@r='H2']/is/t"));
        assertEquals("<材料>\uFFFD&发票",value(ledger,"//c[@r='I2']"));
        assertEquals("2026-04-01 00:15:30",value(ledger,"//c[@r='L2']"));
        assertEquals("A1:H7",value(history,"//dimension/@ref"));
        assertEquals("1",value(history,"//c[@r='C3']"));
        assertEquals("财务人员",value(history,"//c[@r='D3']"));
        assertEquals("退回",value(history,"//c[@r='F3']"));
        assertEquals(OPINION,value(history,"//c[@r='G3']/is/t"));
        assertEquals("2",value(history,"//c[@r='C7']"));
        assertEquals("通过",value(history,"//c[@r='F7']"));
        assertEquals("2026-04-01 00:15:30",value(history,"//c[@r='H7']"));
    }

    @Test void mixedArchiveIncludesOnlyFundedRevisionsInFundingSheet() throws Exception {
        var budget=new Budgets.Funding(2026,3,"0001","=1+1 & <设备>","spent",12850,1,true,
            "2026-03-30T03:00:00Z",TIME);
        archives=List.of(claim(2,500,"archived"),claim(1,12850,"archived",budget));
        var entries=parts(api.export(ticket,Map.of("ids",List.of(1,2))).getBody());
        assertEquals(List.of(2L,1L),audited);
        assertEquals("133.50",value(entries.get("xl/worksheets/sheet1.xml"),"//c[@r='G4']/v"));
        assertEquals("A1:H13",value(entries.get("xl/worksheets/sheet2.xml"),"//dimension/@ref"));
        var workbook=entries.get("xl/workbook.xml");
        assertEquals("项目经费",value(workbook,"//sheet[3]/@name"));
        var rel=workbook.getElementsByTagName("sheet").item(2).getAttributes().getNamedItem("r:id").getNodeValue();
        assertEquals("worksheets/sheet3.xml",value(entries.get("xl/_rels/workbook.xml.rels"),
            "//Relationship[@Id='"+rel+"']/@Target"));
        assertEquals("application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
            value(entries.get("[Content_Types].xml"),"//Override[@PartName='/xl/worksheets/sheet3.xml']/@ContentType"));
        var sheet=entries.get("xl/worksheets/sheet3.xml");
        assertEquals("A1:N2",value(sheet,"//autoFilter/@ref"));
        assertEquals(0,sheet.getElementsByTagName("f").getLength());
        assertEquals("inlineStr",value(sheet,"//c[@r='G2']/@t"));
        assertEquals("inlineStr",value(sheet,"//c[@r='H2']/@t"));
        assertEquals("n",value(sheet,"//c[@r='J2']/@t"));
        assertEquals("n",value(sheet,"//c[@r='K2']/@t"));
        var expected=List.of("DA-0001","BX-0001","2","总务处","2026","3","0001","=1+1 & <设备>",
            "已扣减","128.50","0.01","是","2026-03-30 11:00:00","2026-04-01 00:15:30");
        for(int i=0;i<expected.size();i++) {
            assertEquals(expected.get(i),value(sheet,"//c[@r='"+(char)('A'+i)+"2']"));
        }
    }

    @Test void exactCentSumAndStableArchiveOrder() throws Exception {
        archives=List.of(claim(2,99_999_999_999L,"archived"),claim(1,1,"archived"));
        var ledger=parts(api.export(ticket,Map.of("ids",List.of(1,2))).getBody()).get("xl/worksheets/sheet1.xml");
        assertEquals(List.of(2L,1L),audited);
        assertEquals("BX-0002",value(ledger,"//c[@r='B2']"));
        assertEquals("999999999.99",value(ledger,"//c[@r='G2']"));
        assertEquals("0.01",value(ledger,"//c[@r='G3']"));
        assertEquals("1000000000.00",value(ledger,"//c[@r='G4']"));
    }
}
