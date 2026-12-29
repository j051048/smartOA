package cn.campus.office.platform;

import java.io.*;
import java.math.BigDecimal;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.regex.Pattern;
import java.util.zip.*;
import cn.campus.office.reimbursement.ApprovalRound;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Only the archive contributes to the total. Funding rows describe the archived revision. */
final class LedgerWorkbook {
    private static final DateTimeFormatter BEIJING=DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss",Locale.ROOT)
        .withZone(ZoneId.of("Asia/Shanghai"));
    private static final List<String> STAGES=ApprovalRound.steps();
    private static final Map<String,String> CATEGORIES=Map.of(
        "procurement","采购","repair","维修","rental","设备租赁","service","服务","travel","差旅");
    private static final Map<String,String> DECISIONS=Map.of("approved","通过","rejected","退回");
    private static final Map<String,String> FUNDING_STATES=Map.of("held","已占用","spent","已扣减","released","已释放");

    static String localTime(String instant) {
        return BEIJING.format(Instant.parse(instant));
    }

    static byte[] render(List<ClaimAccess.Claim> claims) {
        var ledger=new Sheet("归档编号","报账单号","归档版本","部门","经办教师","报账分类","金额（元）",
            "报账事由","报账说明","附件数","提交时间（北京时间）","归档时间（北京时间）");
        var history=new Sheet("归档编号","报账单号","报账版本","审批节点","审批人","审批结果","审批意见","审批时间（北京时间）");
        var funding=new Sheet("归档编号","报账单号","归档版本","部门","预算年度","预算版本","项目编码","项目名称",
            "经费状态","经费金额（元）","操作后项目可用余额（元）","提交时预警","占用时间（北京时间）","结算时间（北京时间）");
        BigDecimal total=BigDecimal.ZERO;
        for(var c:claims) {
            var amount=BigDecimal.valueOf(c.amountCents(),2);
            total=total.add(amount);
            ledger.add(c.archiveNo(),c.claimNo(),c.revision(),c.unitName(),c.submitterName(),
                CATEGORIES.getOrDefault(c.category(),c.category()),amount,c.title(),c.description(),c.attachments().size(),
                localTime(c.createdAt()),localTime(c.archivedAt()));
            var b=c.budget();
            if(b!=null) {
                funding.add(c.archiveNo(),c.claimNo(),c.revision(),c.unitName(),b.year(),b.version(),b.projectCode(),b.projectName(),
                    FUNDING_STATES.getOrDefault(b.state(),b.state()),BigDecimal.valueOf(b.amountCents(),2),
                    BigDecimal.valueOf(b.availableAfterCents(),2),b.warning()?"是":"否",localTime(b.heldAt()),
                    b.settledAt()==null?"":localTime(b.settledAt()));
            }
            for(var p:c.records()) {
                history.add(c.archiveNo(),c.claimNo(),p.revision(),STAGES.get(p.stage()-1),p.actorName(),
                    DECISIONS.getOrDefault(p.decision(),p.decision()),p.opinion(),localTime(p.decidedAt()));
            }
        }
        ledger.add("合计","","","","","",total,"","","","","");

        boolean hasFunding=funding.rows.size()>1;
        var buffer=new ByteArrayOutputStream();
        try(var zip=new ZipOutputStream(buffer)) {
            part(zip,"[Content_Types].xml",CONTENT_TYPES.formatted(hasFunding?FUNDING_TYPE:""));
            part(zip,"_rels/.rels",ROOT_RELS);
            part(zip,"xl/workbook.xml",WORKBOOK.formatted(hasFunding?FUNDING_SHEET:""));
            part(zip,"xl/_rels/workbook.xml.rels",WORKBOOK_RELS.formatted(hasFunding?FUNDING_REL:""));
            part(zip,"xl/styles.xml",STYLES);
            ledger.write(zip,"xl/worksheets/sheet1.xml",true);
            history.write(zip,"xl/worksheets/sheet2.xml",false);
            if(hasFunding) funding.write(zip,"xl/worksheets/sheet3.xml",false);
        } catch(IOException e) {
            throw new UncheckedIOException(e);
        }
        return buffer.toByteArray();
    }

    static void start(ZipOutputStream zip,String path) throws IOException {
        var entry=new ZipEntry(path);
        entry.setTimeLocal(LocalDateTime.of(2000,1,1,0,0));
        zip.putNextEntry(entry);
    }
    static void part(ZipOutputStream zip,String path,String xml) throws IOException {
        start(zip,path);
        zip.write(xml.getBytes(UTF_8));
        zip.closeEntry();
    }

    // XML 1.0 excludes several control characters accepted in JSON strings.
    private static final Pattern INVALID_XML=Pattern.compile(
        "[^\\x{9}\\x{A}\\x{D}\\x{20}-\\x{D7FF}\\x{E000}-\\x{FFFD}\\x{10000}-\\x{10FFFF}]");
    static String escaped(String text) {
        return INVALID_XML.matcher(text).replaceAll("\uFFFD").replace("&","&amp;")
            .replace("<","&lt;").replace(">","&gt;").replace("\r","&#13;");
    }

    private static final class Sheet {
        private final int[] widths;
        private final List<Object[]> rows=new ArrayList<>();

        Sheet(String... headers) {
            widths=new int[headers.length];
            add((Object[])headers);
        }
        void add(Object... cells) {
            if(cells.length!=widths.length) throw new IllegalArgumentException("台账列数不一致");
            if(rows.size()>=1_048_576) throw OfficeError.invalid("审批明细超出 Excel 行数限制，请分批导出");
            for(int i=0;i<cells.length;i++) {
                String text=Objects.toString(cells[i],"");
                int width=text.codePoints().map(cp->cp>127?2:1).sum()+4;
                widths[i]=Math.clamp(Math.max(widths[i],width),12,60);
            }
            rows.add(cells);
        }
        private String range(int count) {
            return "A1:"+(char)('A'+widths.length-1)+count;
        }

        void write(ZipOutputStream zip,String path,boolean hasTotal) throws IOException {
            start(zip,path);
            var xml=new BufferedWriter(new OutputStreamWriter(zip,UTF_8));
            xml.write("""
                <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
                  <dimension ref="%s"/>
                  <sheetViews><sheetView workbookViewId="0">
                    <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
                    <selection pane="bottomLeft" activeCell="A2" sqref="A2"/>
                  </sheetView></sheetViews>
                  <sheetFormatPr defaultRowHeight="20"/>
                  <cols>
                """.formatted(range(rows.size())));
            for(int i=0;i<widths.length;i++) {
                int n=i+1;
                xml.write("<col min=\""+n+"\" max=\""+n+"\" width=\""+widths[i]+"\" customWidth=\"1\"/>");
            }
            xml.write("</cols><sheetData>");
            for(int row=1;row<=rows.size();row++) {
                boolean total=hasTotal && row==rows.size();
                Object[] cells=rows.get(row-1);
                xml.write("<row r=\""+row+"\""+(row==1?" ht=\"26\" customHeight=\"1\"":"")+">");
                for(int i=0;i<cells.length;i++) {
                    Object value=cells[i];
                    int style=row==1?1:total?3:0;
                    if(value instanceof BigDecimal) style=total?4:2;
                    xml.write("<c r=\""+(char)('A'+i)+row+"\" s=\""+style+"\"");
                    if(value instanceof Number) {
                        xml.write(" t=\"n\"><v>"+value+"</v></c>");
                    } else {
                        // Inline strings keep identifiers, leading zeroes and formula-like user text literal.
                        xml.write(" t=\"inlineStr\"><is><t xml:space=\"preserve\">");
                        xml.write(escaped(Objects.toString(value,"")));
                        xml.write("</t></is></c>");
                    }
                }
                xml.write("</row>");
            }
            xml.write("</sheetData><autoFilter ref=\""+range(rows.size()-(hasTotal?1:0))+"\"/></worksheet>");
            xml.flush();
            zip.closeEntry();
        }
    }

    private static final String CONTENT_TYPES="""
        <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
          <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
          <Default Extension="xml" ContentType="application/xml"/>
          <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
          <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
          <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
          <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
        %s</Types>
        """;
    private static final String FUNDING_TYPE="""
          <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
        """;
    static final String ROOT_RELS="""
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
        </Relationships>
        """;
    private static final String WORKBOOK="""
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <bookViews><workbookView activeTab="0"/></bookViews>
          <sheets>
            <sheet name="归档台账" sheetId="1" r:id="rId1"/>
            <sheet name="审批明细" sheetId="2" r:id="rId2"/>
        %s  </sheets>
        </workbook>
        """;
    private static final String FUNDING_SHEET="""
            <sheet name="项目经费" sheetId="3" r:id="rId4"/>
        """;
    private static final String WORKBOOK_RELS="""
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
          <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
          <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
        %s</Relationships>
        """;
    private static final String FUNDING_REL="""
          <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
        """;
    private static final String STYLES="""
        <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <fonts count="3">
            <font><sz val="11"/><name val="微软雅黑"/></font>
            <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font>
            <font><b/><sz val="11"/><color rgb="FF154E60"/><name val="微软雅黑"/></font>
          </fonts>
          <fills count="4">
            <fill><patternFill patternType="none"/></fill>
            <fill><patternFill patternType="gray125"/></fill>
            <fill><patternFill patternType="solid"><fgColor rgb="FF155C70"/></patternFill></fill>
            <fill><patternFill patternType="solid"><fgColor rgb="FFE1F2F4"/></patternFill></fill>
          </fills>
          <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
          <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
          <cellXfs count="5">
            <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">
              <alignment vertical="center" wrapText="1"/>
            </xf>
            <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">
              <alignment horizontal="center" vertical="center"/>
            </xf>
            <xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1">
              <alignment vertical="center"/>
            </xf>
            <xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
            <xf numFmtId="4" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/>
          </cellXfs>
          <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
        </styleSheet>
        """;
}
