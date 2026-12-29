package cn.campus.office.platform;

import java.io.*;
import java.util.*;
import java.util.zip.*;
import org.junit.jupiter.api.Test;
import cn.campus.office.platform.StaffWorkbook.Input;
import cn.campus.office.platform.VoucherWorkbook.Sheet;
import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

class StaffWorkbookTest {
    private static final Map<String,StaffImportApi.Unit> UNITS=Map.of("EDU",new StaffImportApi.Unit(3,"教学部"));
    private static final String PASSWORD="临时账号Test39";

    private static byte[] pack(Sheet sheet) {
        return VoucherWorkbook.pack(List.of(sheet,new Sheet("填写说明","不应导入")),"教职工导入");
    }

    @Test void readsInlineTextAndOriginalRowNumbersWithoutEchoingPasswords() {
        var sheet=new Sheet("教职工",StaffWorkbook.HEADER);
        sheet.add("00087","陈老师","EDU","经办教师、部门负责人",PASSWORD,"是");
        sheet.add(new Object[6]);
        sheet.add("test_2","李老师","EDU","finance，校领导",PASSWORD,"否");
        var inputs=StaffWorkbook.read(pack(sheet));
        var rows=StaffImportApi.validate(inputs,UNITS,Set.of());
        assertEquals(2,rows.size());
        assertEquals(new StaffImportApi.Row(2,"00087","陈老师","EDU","教学部",
            List.of("teacher","department_head"),true,List.of()),rows.getFirst());
        assertEquals(new StaffImportApi.Row(4,"test_2","李老师","EDU","教学部",
            List.of("finance","school_leader"),false,List.of()),rows.getLast());
        assertFalse(rows.toString().contains(PASSWORD));
        assertFalse(inputs.toString().contains(PASSWORD));
    }

    @Test void duplicateAndUnknownFieldsAreReportedForEachAffectedRow() {
        var rows=StaffImportApi.validate(List.of(
            new Input(2,new String[]{"user01","李老师","EDU","教师，teacher",PASSWORD,"是"}),
            new Input(3,new String[]{"user01 ","","missing","super_admin","123","?"}),
            new Input(4,new String[]{"test","王老师","EDU","财务人员","45678901234","1"})
        ),UNITS,Set.of("user01"));
        assertTrue(rows.getFirst().errors().containsAll(List.of("工号已存在","工号在表内重复","请选择有效且不重复的角色")));
        assertEquals(7,rows.get(1).errors().size());
        assertTrue(rows.get(1).roles().isEmpty());
        assertTrue(rows.getLast().errors().getFirst().contains("过弱"));
    }

    @Test void rejectsNonStaffRolesEvenWhenMixedWithValidOnes() {
        for(String role:List.of("super_admin","administrator","repairer","vendor","unknown","")) {
            var input=new Input(2,new String[]{"test","王老师","EDU","teacher,"+role,PASSWORD,"是"});
            var row=StaffImportApi.validate(List.of(input),UNITS,Set.of()).getFirst();
            assertTrue(row.roles().isEmpty());
            assertFalse(row.errors().isEmpty());
        }
    }

    @Test void headerOnlyMalformedAndOversizedListsAreRejected() {
        assertThrows(OfficeError.class,()->StaffWorkbook.read(StaffWorkbook.template(UNITS)));
        assertThrows(OfficeError.class,()->StaffWorkbook.read(pack(new Sheet("教职工","工号","密码"))));
        var sheet=new Sheet("教职工",StaffWorkbook.HEADER);
        for(int i=0;i<=StaffWorkbook.LIMIT;i++) sheet.add("test"+i,"李老师","EDU","教师",PASSWORD,"是");
        assertTrue(assertThrows(OfficeError.class,()->StaffWorkbook.read(pack(sheet))).getMessage().contains("100"));
    }

    // Model the shared string table and absolute relationship target used by other spreadsheet editors.
    private static byte[] edited(String xml,String extra) throws IOException {
        var buffer=new ByteArrayOutputStream();
        try(var zip=new ZipOutputStream(buffer)) {
            part(zip,"xl/workbook.xml","""
                <workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
                    <sheets><sheet name="教职工" r:id="tab"/></sheets>
                </workbook>""");
            part(zip,"xl/_rels/workbook.xml.rels","""
                <Relationships><Relationship Id="tab" Target="/xl/worksheets/sheet2.xml"/></Relationships>""");
            part(zip,"xl/sharedStrings.xml","""
                <sst><si><t>工号</t></si><si><t>姓名</t></si><si><t>部门编码</t></si><si><t>角色</t></si>
                <si><t>初始密码</t></si><si><t>启用</t></si><si><r><t>00</t></r><r><t>123</t></r></si></sst>""");
            part(zip,"xl/worksheets/sheet2.xml",xml);
            if(!extra.isEmpty()) part(zip,"unused.xml",extra);
        }
        return buffer.toByteArray();
    }
    private static void part(ZipOutputStream zip,String path,String content) throws IOException {
        zip.putNextEntry(new ZipEntry(path));
        zip.write(content.getBytes(UTF_8));
        zip.closeEntry();
    }
    private static final String XML="""
        <worksheet><sheetData>
            <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c>
                <c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c></row>
            <row r="2"><c r="A2" t="s"><v>6</v></c><c r="F2" t="b"><v>1</v></c></row>
        </sheetData></worksheet>""";

    @Test void handlesSharedRichTextSparseCellsAndBooleans() throws IOException {
        var row=StaffWorkbook.read(edited(XML,"")).getFirst();
        assertArrayEquals(new String[]{"00123","","","","","1"},row.cells());
    }

    @Test void rejectsFormulasHiddenRowsDoctypeAndOversizedUnusedParts() {
        for(var invalid:List.of(XML.replace("<v>6","<f>1+1</f><v>6"),XML.replace("r=\"2\"","r=\"2\" hidden=\"1\""),
            "<!DOCTYPE worksheet [<!ENTITY text 'invalid'>]>"+XML,XML.replace("<v>6","<v>1234"))) {
            assertThrows(OfficeError.class,()->StaffWorkbook.read(edited(invalid,"")));
        }
        assertThrows(OfficeError.class,()->StaffWorkbook.read(edited(XML,"x".repeat(4*1024*1024+1))));
    }

    @Test void onlySuperAdministratorCanAccessAllThreeRoutes() {
        var api=new StaffImportApi(null,null);
        var ticket=new OfficeSecurity.Ticket("",new OfficeStore.Account(5,"user01","行政",1,"学校",List.of("administrator"),true));
        assertEquals(403,assertThrows(OfficeError.class,()->api.template(ticket)).status);
        assertEquals(403,assertThrows(OfficeError.class,()->api.preview(ticket,null)).status);
        assertEquals(403,assertThrows(OfficeError.class,()->api.confirm(ticket,null,"")).status);
    }
}
