package cn.campus.office.platform;

import java.io.*;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.util.*;
import java.util.zip.ZipOutputStream;
import static cn.campus.office.platform.FinanceReview.*;
import static cn.campus.office.platform.LedgerWorkbook.*;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Read-only audit snapshot of one authorized claim revision. All amounts are in yuan in the workbook. */
final class VoucherWorkbook {
    private static final Map<String,String> FIELD=Map.ofEntries(
        Map.entry("number","票据号码"),Map.entry("invoiceCode","发票代码"),Map.entry("date","日期"),
        Map.entry("buyer","购买方"),Map.entry("seller","销售方"),Map.entry("totalCents","合计金额（元）"),
        Map.entry("netCents","未税金额（元）"),Map.entry("taxCents","税额（元）"),Map.entry("name","品名"),
        Map.entry("quantity","数量"),Map.entry("unitPrice","单价（元）"),Map.entry("amountCents","行金额（元）"),
        Map.entry("taxRate","税率（%）"),Map.entry("addLine","补录明细"),Map.entry("deleteLine","删除明细"));
    private static final Map<String,String> STATES=Map.of(
        "ready","已识别","skipped","非票据","not_run","尚未识别","running","识别中","failed","识别失败",
        "warning","有预警","manual_review","需人工核对","in_review","审批中","archived","已归档","rejected","已退回");
    private static final Map<String,String> KINDS=Map.of("invoice","发票","receipt","签收单","unknown","待核对",
        "approval","采购审批单","minutes","会议纪要","contract","合同");

    static byte[] write(ClaimAccess.Claim claim,Result result,int policyVersion,String actor,Instant exportedAt) {
        return write(claim,result,policyVersion,actor,exportedAt,null);
    }

    static byte[] write(ClaimAccess.Claim claim,Result result,int policyVersion,String actor,Instant exportedAt,
                        JointReview.Result joint) {
        var summary=new Sheet("审核摘要",new int[]{21,36,21,36});
        summary.add("财务审核报告    /    "+claim.claimNo()+"    ·    第 "+claim.revision()+" 版");
        summary.add("经办教师",claim.submitterName(),"部门",claim.unitName());
        summary.add("报账类别",Map.of("procurement","采购","repair","维修","rental","设备租赁","service","服务","travel","差旅")
            .getOrDefault(claim.category(),claim.category()),"原始附件数",claim.attachments().size());
        summary.add("报账事由",claim.title());
        summary.add("情况说明",claim.description());
        summary.add("提交时间",localTime(claim.createdAt()),"流程状态",STATES.getOrDefault(claim.state(),claim.state()));
        summary.add("归档编号",claim.archiveNo(),"归档时间",claim.archivedAt()==null?null:localTime(claim.archivedAt()));
        summary.add("材料规则","V"+claim.ruleVersion()+" · "+claim.policyName(),"风控规则","V"+policyVersion);
        summary.add("金额核对    /    人民币元");
        var basis=result.thresholdBasis();
        summary.add("本次报账",money(claim.amountCents()),basis.label+"预警起点",money(result.thresholdCents()));
        summary.add("发票合计",money(result.invoiceTotalCents()),"发票与报账差额",difference(result.invoiceTotalCents(),claim.amountCents()));
        summary.add("签收单合计",money(result.receiptTotalCents()),"签收与报账差额",difference(result.receiptTotalCents(),claim.amountCents()));
        long warnings=result.issues().stream().filter(i->i.level().equals("warning")).count();
        summary.add("核算提示",STATES.getOrDefault(result.status(),result.status()),"修正版本",result.editVersion());
        summary.add("预警项",new Cell(warnings,warnings>0?Style.ALERT:Style.PLAIN),"待核对项",result.issues().size()-warnings);
        summary.add("核对说明","差额为票面合计减报账金额。空白表示未取得或不适用。达到"+basis.label+"预警起点即提示。");
        summary.add("复核依据","票据清单和明细核算采用已保存的值。字段证据保留识别原文。修正记录列出每次改动及原因。");
        summary.add("使用范围","仅供财务人工核对。审批进度见审批历史。报告不代表付款、入账或票据验真。");
        summary.add("导出人",actor,"导出时间",localTime(exportedAt.toString()));
        summary.add("时间口径","所有时间均为北京时间。导出仅反映该时点的核算情况。");

        var docs=new Sheet("票据清单","附件","材料类别","识别状态","票据类型","票据号码","发票代码","日期",
            "合计（元）","未税（元）","税额（元）","购买方","销售方","页数","识别引擎","数据来源");
        var items=new Sheet("明细核算","附件","项次","品名","数量","单价（元）","行金额（元）","税率（%）","税额（元）",
            basis.label+"检查","页码","起始行","识别置信度","数量×单价（元）","行金额减复算值（元）","按行金额复算税额（元）");
        var signals=new Sheet("风险提示","级别","附件或范围","页码","核对内容","提示代码");
        var evidence=new Sheet("字段证据","附件","字段或项次","原始识别值","页码","起始行","识别置信度","原文");
        var history=new Sheet("修正记录","修正版本","附件","位置","修正字段","原值","修正值","修正人","时间（北京时间）","修正原因");
        var approvals=new Sheet("审批历史","报账版本","审批节点","审批人","决定","审批时间（北京时间）","审批意见");
        var files=new HashMap<Long,String>();
        for(var f:claim.attachments()) files.put(f.id(),f.name());
        for(var doc:result.documents()) {
            var label=claim.attachments().stream().filter(f->f.id()==doc.id()).findFirst()
                .map(ClaimAccess.Attachment::label).orElse(doc.declared());
            boolean ready=doc.state().equals("ready");
            String ref="附件 "+doc.id()+" · "+doc.name();
            files.put(doc.id(),ref);
            docs.add(ref,label,STATES.getOrDefault(doc.state(),doc.state()),ready?KINDS.get(doc.kind()):null,
                doc.number(),doc.invoiceCode(),doc.date(),money(doc.totalCents()),money(doc.netCents()),money(doc.taxCents()),
                doc.buyer(),doc.seller(),doc.pages()>0?doc.pages():null,doc.engine(),ready?(doc.cached()?"缓存复用":"本次识别"):null);
            for(var e:doc.evidence()) source(evidence,ref,e.field(),e.value(),e.page(),e.line(),e.confidence(),e.text());
            for(int i=0;i<doc.lines().size();i++) {
                var line=doc.lines().get(i);
                var price=line.unitPriceCents();
                var checked=basis.read(line);
                Object badge=checked==null?new Cell("待核对",Style.NOTE)
                    :checked>=result.thresholdCents()?new Cell(basis.label+"预警",Style.ALERT):"低于阈值";
                var calculated=product(line.quantity(),line.unitPrice());
                var delta=calculated==null || line.amountCents()==null?null:money(line.amountCents()).subtract(calculated);
                var tax=line.amountCents()==null?null:product(BigDecimal.valueOf(line.amountCents(),4).toPlainString(),line.taxRate());
                items.add(ref,i+1,line.name(),decimal(line.quantity()),line.unitPrice()==null?money(price):decimal(line.unitPrice()),
                    money(line.amountCents()),decimal(line.taxRate()),money(line.taxCents()),badge,line.sourcePage(),positive(line.line()),
                    line.manual()?new Cell("人工补录",Style.NOTE):new Cell(line.confidence(),Style.PERCENT),
                    calculation(calculated,false),calculation(delta,true),calculation(tax,false));
                if(!line.manual()) source(evidence,ref,"明细第 "+(i+1)+" 项",null,line.page(),line.line(),line.confidence(),line.evidence());
            }
        }
        for(var risk:result.issues()) signals.add(risk.level().equals("warning")?
            new Cell("预警",Style.ALERT):new Cell("待核对",Style.NOTE),
            risk.attachmentId()==null?"整单":files.get(risk.attachmentId()),risk.page(),risk.message(),risk.code());
        for(var edit:result.history()) for(var delta:edit.changes()) {
            history.add(edit.version(),files.get(edit.attachmentId()),
                delta.lineIndex()==null?"票头":"明细第 "+(delta.lineIndex()+1)+" 项",
                FIELD.getOrDefault(delta.field(),delta.field()),change(delta.field(),delta.before()),change(delta.field(),delta.after()),
                edit.actor(),localTime(edit.createdAt()),edit.reason());
        }
        for(var rec:claim.records()) {
            approvals.add(rec.revision(),rec.label(),rec.actorName(),
                rec.decision().equals("approved")?"通过":"退回",localTime(rec.decidedAt()),rec.opinion());
        }
        var sheets=new ArrayList<>(List.of(summary,docs,items,signals,evidence,history,approvals));
        if(joint!=null && "ready".equals(joint.status())) jointSheets(sheets,summary,joint);
        return pack(sheets);
    }

    private static String jointField(String field) {
        if(field==null) return null;
        return switch(field) {
            case "kind" -> "材料类型";
            case "amountCents" -> "金额（元）";
            case "buyer" -> "采购方";
            case "seller" -> "供应方";
            default -> FIELD.getOrDefault(field,field);
        };
    }

    // The joint result was calculated against this same claim revision. Show the saved
    // decisions and effective values, never a second calculation or the binding tokens.
    private static void jointSheets(List<Sheet> sheets,Sheet summary,JointReview.Result joint) {
        summary.add("材料联合审核");
        summary.add("财务核对",joint.confirmed()?"已核对":new Cell("待核对",Style.NOTE),
            "联合提示数",joint.findings().size());
        summary.add("适用清单","V"+joint.ruleVersion()+" · "+joint.policyName(),"票据修正版本",joint.editVersion());
        summary.add("核对范围","材料齐套按有效份数统计。材料比对列示当前取值，材料原文保留识别引文。历史意见仅供追溯。");
        var counts=new Sheet("材料齐套","材料名称","材料编码","最少份数","最多份数","上传份数","有效份数","待补或待核份数","份数核对");
        for(var c:joint.requirements()) {
            int gap=Math.max(0,c.min()-c.verified());
            Object status=c.submitted()<c.min()?new Cell("上传不足",Style.ALERT):
                c.submitted()>c.max()?new Cell("上传超限",Style.ALERT):
                c.verified()<c.submitted()?new Cell("请核对有效性",Style.NOTE):
                c.submitted()==0?"选交未附":"符合份数";
            counts.add(c.label(),c.code(),c.min(),c.max(),c.submitted(),c.verified(),gap,status);
        }
        var docs=new Sheet("材料比对","附件","申报材料","识别类型","识别状态","金额（元）","金额口径","业务日期",
            "采购方","供应方","人工修正字段","重复原件对应附件","合同专审");
        var risks=new Sheet("联合提示","级别","核验维度","提示内容","关联附件","核对字段","提示代码");
        var sources=new Sheet("材料原文","附件","字段","当前值（金额为元）","页码","起始行","识别置信度","原文");
        var notes=new Sheet("核对意见","适用状态","核对人","核对时间（北京时间）","核对意见","记录编号");
        var files=new HashMap<Long,String>();
        for(var d:joint.documents()) files.put(d.id(),"附件 "+d.id()+" · "+d.name());
        for(var d:joint.documents()) {
            var ref=files.get(d.id());
            var kind=KINDS.get(d.kind());
            var basis=d.limit()?"预算或上限":switch(d.kind()) {
                case "invoice","receipt" -> "票面合计";
                case "approval" -> "审批金额";
                case "minutes" -> "议定金额";
                case "contract" -> "合同金额";
                default -> "待核对";
            };
            boolean contract="contract".equals(d.code()) || "contract".equals(d.kind());
            docs.add(ref,d.label(),kind,STATES.getOrDefault(d.state(),d.state()),money(d.amountCents()),
                d.amountCents()==null?null:basis,d.date(),d.buyer(),d.seller(),
                String.join("、",d.corrected().stream().map(VoucherWorkbook::jointField).toList()),
                files.get(d.duplicateOf()),contract?(d.contractReviewed()?"已复核":new Cell("待复核",Style.NOTE)):null);
            for(var e:d.evidence()) {
                Object current=switch(e.field()) {
                    case "kind" -> kind;
                    case "amountCents" -> money(d.amountCents());
                    case "date" -> d.date();
                    case "buyer" -> d.buyer();
                    case "seller" -> d.seller();
                    default -> null;
                };
                source(sources,ref,jointField(e.field()),current,e.page(),e.line(),e.confidence(),e.text());
            }
        }
        var groups=Map.of("completeness","材料齐套","amount","金额","date","日期","party","交易主体");
        for(var f:joint.findings()) {
            var level=switch(f.level()) {
                case "high" -> new Cell("高风险",Style.ALERT);
                case "medium" -> new Cell("中风险",Style.NOTE);
                default -> new Cell("待核对",Style.NOTE);
            };
            risks.add(level,groups.get(f.group()),f.message(),f.attachments().isEmpty()?"整单":
                String.join("\n",f.attachments().stream().map(files::get).toList()),jointField(f.field()),f.code());
        }
        for(var d:joint.documents()) for(var notice:d.notices())
            risks.add(new Cell("原件说明",Style.NOTE),"识别依据",notice,files.get(d.id()),null,null);
        for(var n:joint.history()) {
            boolean current=joint.confirmed() && joint.token().equals(n.token());
            notes.add(current?"当前有效":new Cell("历史已失效",Style.NOTE),n.actor(),localTime(n.createdAt()),
                n.note(),Long.toString(n.id()));
        }
        sheets.addAll(List.of(counts,docs,risks,sources,notes));
    }

    private static Integer positive(int value) { return value>0?value:null; }

    private static void source(Sheet sheet,String ref,String field,Object original,int page,int line,double score,String text) {
        // Split long OCR rows at character boundaries rather than truncating the source in Excel.
        for(int start=0;start<text.length();) {
            int end=Math.min(start+460,text.length());
            if(end<text.length() && Character.isHighSurrogate(text.charAt(end-1)) && Character.isLowSurrogate(text.charAt(end))) end--;
            sheet.add(ref,field+(start==0?"":"（续）"),start==0?original:null,page,positive(line),
                new Cell(score,Style.PERCENT),text.substring(start,end));
            start=end;
        }
    }

    private static BigDecimal money(Long cents) { return cents==null?null:BigDecimal.valueOf(cents,2); }
    private static BigDecimal product(String left,String right) {
        if(left==null || right==null) return null;
        return new BigDecimal(left).multiply(new BigDecimal(right)).setScale(2,RoundingMode.HALF_UP);
    }
    private static Object calculation(BigDecimal n,boolean delta) {
        if(n==null) return null;
        return new Cell(n.precision()>15?n.toPlainString():n,delta && n.signum()!=0?Style.DIFFERENCE:Style.MONEY);
    }
    private static Object difference(Long total,long claimed) {
        if(total==null) return null;
        return new Cell(money(total-claimed),total==claimed?Style.MONEY:Style.DIFFERENCE);
    }
    private static Object change(String field,String value) {
        if(value==null) return "（空）";
        if(field.endsWith("Cents")) return money(Long.valueOf(value));
        if(Set.of("quantity","taxRate","unitPrice").contains(field)) return decimal(value);
        return value;
    }

    private enum Style {
        PLAIN(0,0,0), HEADING(1,2,0), LABEL(2,3,0), MONEY(0,0,4), ALERT(3,4,0),
        NOTE(4,5,0), DIFFERENCE(3,4,4), PERCENT(0,0,10), BANNER(5,6,0), PRECISE(0,0,164);
        final int font,fill,format;
        Style(int font,int fill,int format) { this.font=font; this.fill=fill; this.format=format; }
    }
    private record Cell(Object value,Style style) {}
    private static Cell decimal(String text) {
        if(text==null) return new Cell(null,Style.PLAIN);
        try {
            var n=new BigDecimal(text);
            // Excel only stores 15 significant digits. Keep unusually precise OCR values verbatim.
            if(n.precision()<=15 && n.scale()>=0 && n.scale()<=12) return new Cell(n,Style.PRECISE);
        } catch(NumberFormatException ignored) { /* Keep unparsed recognizer text literal. */ }
        return new Cell(text,Style.PLAIN);
    }

    // Adapted from Nexus Kuaiji reports/xlsx.py (_Sheet and _cell_xml), and Nexus
    // Command services/data_export_service.py (_generate_xlsx, sampled widths and frozen headings).
    static final class Sheet {
        private final String title;
        private final int[] widths;
        private final List<Object[]> rows=new ArrayList<>();
        private final boolean summary;
        Sheet(String title,int[] widths) {
            this.title=title; this.widths=widths; summary=true;
        }
        Sheet(String title,String... headings) {
            this.title=title; widths=new int[headings.length]; summary=false;
            add((Object[])headings);
        }
        private static int width(String s) { return s.codePoints().map(c->c>127?2:1).sum(); }
        private static Object raw(Object obj) { return obj instanceof Cell c?c.value:obj; }
        void add(Object... cells) {
            if(rows.size()>=1_048_576) throw OfficeError.invalid("报告内容超出 Excel 行数限制");
            if(!summary && cells.length!=widths.length) throw new IllegalArgumentException("报告列数不一致");
            if(!summary && rows.size()<=50) for(int i=0;i<cells.length;i++) {
                int w=width(Objects.toString(raw(cells[i]),""))+4;
                widths[i]=Math.clamp(Math.max(widths[i],w),11,60);
            }
            rows.add(cells);
        }
        private Cell cell(Object raw,int row,int col) {
            if(raw instanceof Cell styled) return styled;
            Style style=row==1?(summary?Style.BANNER:Style.HEADING):
                summary && rows.get(row-1).length==1?Style.HEADING:
                summary && col%2==0?Style.LABEL:
                raw instanceof BigDecimal?Style.MONEY:Style.PLAIN;
            return new Cell(raw,style);
        }
        private int height(int row,Object[] values) {
            if(row==1) return summary?40:30;
            int lines=1;
            for(int i=0;i<values.length;i++) if(raw(values[i]) instanceof String s) {
                int capacity=summary && i==1 && values.length==2?87:widths[i]-3;
                int count=0;
                for(String part:s.split("\n",-1)) count+=Math.max(1,(width(part)+capacity-1)/capacity);
                lines=Math.max(lines,count);
            }
            return Math.min(400,(summary?10:6)+lines*18);
        }
        private void write(ZipOutputStream zip,int index,String section) throws IOException {
            start(zip,"xl/worksheets/sheet"+index+".xml");
            var xml=new BufferedWriter(new OutputStreamWriter(zip,UTF_8));
            var range="A1:"+(char)('A'+widths.length-1)+rows.size();
            xml.write("""
                <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
                  <sheetPr><tabColor rgb="FF126D70"/><pageSetUpPr fitToPage="1"/></sheetPr>
                  <dimension ref="%s"/>
                  <sheetViews><sheetView workbookViewId="0" showGridLines="0">
                    <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
                  </sheetView></sheetViews>
                  <sheetFormatPr defaultRowHeight="22"/>
                  <cols>
                """.formatted(range));
            for(int i=0;i<widths.length;i++) {
                int n=i+1;
                xml.write("<col min=\""+n+"\" max=\""+n+"\" width=\""+widths[i]+"\" customWidth=\"1\"/>");
            }
            xml.write("</cols><sheetData>");
            var merges=new ArrayList<String>();
            for(int r=1;r<=rows.size();r++) {
                var cells=rows.get(r-1);
                xml.write("<row r=\""+r+"\" ht=\""+height(r,cells)+"\" customHeight=\"1\">");
                if(summary && cells.length<4) merges.add((cells.length==1?"A":"B")+r+":D"+r);
                for(int i=0;i<cells.length;i++) {
                    var c=cell(cells[i],r,i);
                    xml.write("<c r=\""+(char)('A'+i)+r+"\" s=\""+c.style.ordinal()+"\"");
                    if(c.value==null) xml.write("/>");
                    else if(c.value instanceof Number) {
                        String number=c.value instanceof BigDecimal d?d.toPlainString():c.value.toString();
                        xml.write(" t=\"n\"><v>"+number+"</v></c>");
                    } else {
                        xml.write(" t=\"inlineStr\"><is><t xml:space=\"preserve\">");
                        xml.write(escaped(c.value.toString()));
                        xml.write("</t></is></c>");
                    }
                }
                xml.write("</row>");
            }
            xml.write("</sheetData>");
            if(!summary) xml.write("<autoFilter ref=\""+range+"\"/>");
            if(!merges.isEmpty()) {
                xml.write("<mergeCells count=\""+merges.size()+"\">");
                for(String merged:merges) xml.write("<mergeCell ref=\""+merged+"\"/>");
                xml.write("</mergeCells>");
            }
            xml.write("<pageMargins left=\"0.25\" right=\"0.25\" top=\"0.4\" bottom=\"0.5\" header=\"0.2\" footer=\"0.2\"/>");
            xml.write("<pageSetup paperSize=\"9\" orientation=\""+(summary?"portrait":"landscape")+"\" fitToWidth=\"1\" fitToHeight=\"0\"/>");
            xml.write("<headerFooter><oddFooter>&amp;L校园智慧办公 · "+escaped(section)+"    "+title+"&amp;R第 &amp;P 页 / 共 &amp;N 页</oddFooter></headerFooter></worksheet>");
            xml.flush();
            zip.closeEntry();
        }
    }

    private static String styles() {
        var xml=new StringBuilder("""
            <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
              <numFmts count="1"><numFmt numFmtId="164" formatCode="0.00##########"/></numFmts>
              <fonts count="6">
            """);
        for(String rgb:List.of("203344","FFFFFF","08565F","A0281D","8C520A")) {
            boolean normal=rgb.equals("203344");
            xml.append("<font>").append(normal?"":"<b/>").append("<sz val=\"11\"/><color rgb=\"FF")
                .append(rgb).append("\"/><name val=\"微软雅黑\"/></font>");
        }
        xml.append("""
              <font><b/><sz val="15"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font>
            </fonts><fills count="7">
              <fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
            """);
        for(String rgb:List.of("126D70","E2F3F2","FFE8E2","FFF2D4","11384B"))
            xml.append("<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF").append(rgb).append("\"/></patternFill></fill>");
        xml.append("""
             </fills><borders count="1"><border><left/><right/><top/><bottom style="thin"><color rgb="FFE0EBEE"/></bottom><diagonal/></border></borders>
             <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
             <cellXfs count="%d">
             """.formatted(Style.values().length));
        for(var s:Style.values()) {
            xml.append("<xf numFmtId=\"").append(s.format).append("\" fontId=\"").append(s.font).append("\" fillId=\"")
                .append(s.fill).append("\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyNumberFormat=\"1\" applyAlignment=\"1\">")
                .append("<alignment vertical=\"center\" wrapText=\"1\"")
                .append(s==Style.HEADING || s==Style.BANNER?" horizontal=\"center\"":"").append("/></xf>");
        }
        return xml.append("</cellXfs><cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles></styleSheet>").toString();
    }

    private static byte[] pack(List<Sheet> sheets) {
        return pack(sheets,"财务审核");
    }
    static byte[] pack(List<Sheet> sheets,String section) {
        var types=new StringBuilder("""
            <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
              <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
              <Default Extension="xml" ContentType="application/xml"/>
              <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
              <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
            """);
        String rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        var book=new StringBuilder("<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\""+rel+"\"><sheets>");
        var rels=new StringBuilder("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">")
            .append("<Relationship Id=\"styles\" Type=\"").append(rel).append("/styles\" Target=\"styles.xml\"/>");
        var buffer=new ByteArrayOutputStream();
        try(var zip=new ZipOutputStream(buffer)) {
            for(int n=1;n<=sheets.size();n++) {
                var sheet=sheets.get(n-1);
                var path="worksheets/sheet"+n+".xml";
                types.append("<Override PartName=\"/xl/").append(path).append("\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>");
                book.append("<sheet name=\"").append(sheet.title).append("\" sheetId=\"").append(n).append("\" r:id=\"rId").append(n).append("\"/>");
                rels.append("<Relationship Id=\"rId").append(n).append("\" Type=\"").append(rel).append("/worksheet\" Target=\"").append(path).append("\"/>");
                sheet.write(zip,n,section);
            }
            part(zip,"[Content_Types].xml",types.append("</Types>").toString());
            part(zip,"_rels/.rels",ROOT_RELS);
            part(zip,"xl/workbook.xml",book.append("</sheets></workbook>").toString());
            part(zip,"xl/_rels/workbook.xml.rels",rels.append("</Relationships>").toString());
            part(zip,"xl/styles.xml",styles());
        } catch(IOException e) { throw new UncheckedIOException(e); }
        return buffer.toByteArray();
    }
}
