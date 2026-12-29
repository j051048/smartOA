package cn.campus.office.platform;

import cn.campus.office.platform.VoucherWorkbook.Sheet;
import java.io.*;
import java.util.*;
import java.util.zip.*;
import javax.xml.XMLConstants;
import javax.xml.stream.*;
import static cn.campus.office.platform.OfficeError.invalid;

/** Reads the six template columns only. Never evaluates formulas or follows external relationships. */
final class StaffWorkbook {
    static final String[] HEADER={"工号","姓名","部门编码","角色","初始密码","启用"};
    static final int LIMIT=100;
    record Input(int row,String[] cells) {
        @Override public String toString() { return "教职工第 "+row+" 行"; }
    }

    static byte[] template(Map<String,StaffImportApi.Unit> units) {
        var sheet=new Sheet("教职工",HEADER);
        var help=new Sheet("填写说明","字段","填写要求");
        help.add("导入规则","仅导入第一张表。保留首行，六列必填。每次最多新增 100 人，不覆盖已有账号。");
        help.add("工号","登录账号。3 至 32 位英文、数字、短横线或下划线。有前导零请先设为文本。");
        help.add("姓名","最多 60 字。");
        help.add("部门编码","请复制第三张表的编码。");
        help.add("角色","可多选，用顿号或逗号分隔。例如 经办教师、部门负责人");
        help.add("可用角色","经办教师、部门负责人、财务人员、分管领导、校领导。");
        help.add("初始密码","10 至 64 位，最多 72 字节。避免纯数字和重复字符，逐人分配独立密码。");
        help.add("启用","填 是 或 否。停用的账号无法登录。");
        help.add("安全提示","请使用文本格式，勿填公式。表内含明文密码，请妥善保管，导入后及时删除。");
        var codes=new Sheet("部门编码","部门编码","部门名称");
        units.forEach((code,unit)->codes.add(code,unit.name()));
        return VoucherWorkbook.pack(List.of(sheet,help,codes),"教职工导入");
    }

    static List<Input> read(byte[] bytes) {
        try {
            var parts=unzip(bytes);
            var factory=XMLInputFactory.newDefaultFactory();
            factory.setProperty(XMLInputFactory.SUPPORT_DTD,false);
            factory.setProperty(XMLInputFactory.IS_SUPPORTING_EXTERNAL_ENTITIES,false);
            factory.setProperty(XMLConstants.ACCESS_EXTERNAL_DTD,"");
            factory.setProperty("jdk.xml.maxElementDepth","48");
            factory.setXMLResolver((publicId,systemId,base,ns)->{throw new XMLStreamException();});
            var id=first(factory,parts.get("xl/workbook.xml"),"sheet");
            if(!Set.of("","visible").contains(attr(id,"state"))) throw invalid("请取消第一张工作表的隐藏状态");
            String rel=id.getAttributeValue("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id");
            id.close();
            if(rel==null || rel.isBlank()) throw malformed();
            var links=first(factory,parts.get("xl/_rels/workbook.xml.rels"),"Relationships");
            String target=null;
            while(find(links,"Relationship")) if(rel.equals(attr(links,"Id"))) {
                if(target!=null || "External".equals(attr(links,"TargetMode"))) throw malformed();
                target=attr(links,"Target");
            }
            links.close();
            if(target==null || !target.matches("(/xl/)?worksheets/sheet[0-9]+\\.xml")) throw malformed();
            var shared=new ArrayList<String>();
            if(parts.containsKey("xl/sharedStrings.xml")) {
                var strings=first(factory,parts.get("xl/sharedStrings.xml"),"sst");
                while(find(strings,"si")) {
                    if(shared.size()>=4096) throw invalid("表格内容过多，请复制数据到空白模板");
                    shared.add(value(strings,"si","t",0));
                }
                strings.close();
            }
            var sheet=first(factory,parts.get(target.startsWith("/")?target.substring(1):"xl/"+target),"sheetData");
            var rows=rows(sheet,shared);
            sheet.close();
            return rows;
        } catch(IOException | XMLStreamException | IllegalArgumentException ex) {
            // Parser diagnostics can contain the uploaded credentials. Do not return or log them.
            throw malformed();
        }
    }

    private static OfficeError malformed() {
        return invalid("无法读取工作簿，请使用未加密的 .xlsx 导入模板");
    }

    private static Map<String,byte[]> unzip(byte[] bytes) throws IOException {
        var parts=new HashMap<String,byte[]>();
        int remaining=12*1024*1024;
        try(var zip=new ZipInputStream(new ByteArrayInputStream(bytes))) {
            for(ZipEntry entry;(entry=zip.getNextEntry())!=null;) {
                var name=entry.getName();
                if(name.startsWith("/") || name.contains("\\") || name.contains("../") || name.contains(":")
                    || name.toLowerCase(Locale.ROOT).endsWith(".bin") || parts.containsKey(name)) throw malformed();
                int limit=Math.min(remaining,4*1024*1024);
                if(parts.size()>=128 || entry.getSize()>limit) throw invalid("工作簿解压后过大或文件过多");
                var data=zip.readNBytes(limit+1);
                if(data.length>limit) throw invalid("工作簿解压后过大");
                remaining-=data.length;
                parts.put(name,data);
            }
        }
        return parts;
    }

    private static XMLStreamReader first(XMLInputFactory factory,byte[] bytes,String tag) throws XMLStreamException {
        if(bytes==null) throw malformed();
        var xml=factory.createXMLStreamReader(new ByteArrayInputStream(bytes));
        if(!find(xml,tag)) throw malformed();
        return xml;
    }

    private static int next(XMLStreamReader xml) throws XMLStreamException {
        int event=xml.next();
        if(event==XMLStreamConstants.DTD || event==XMLStreamConstants.ENTITY_REFERENCE) throw malformed();
        return event;
    }
    private static boolean find(XMLStreamReader xml,String tag) throws XMLStreamException {
        while(xml.hasNext()) if(next(xml)==XMLStreamConstants.START_ELEMENT && tag.equals(xml.getLocalName())) return true;
        return false;
    }
    private static String attr(XMLStreamReader xml,String key) {
        return Objects.toString(xml.getAttributeValue(null,key),"");
    }

    private static List<Input> rows(XMLStreamReader xml,List<String> shared) throws XMLStreamException {
        int previous=0,scanned=0;
        var rows=new ArrayList<Input>();
        while(xml.hasNext()) {
            int event=next(xml);
            if(event==XMLStreamConstants.END_ELEMENT && xml.getLocalName().equals("sheetData")) break;
            if(event!=XMLStreamConstants.START_ELEMENT) continue;
            if(!xml.getLocalName().equals("row") || ++scanned>2048) throw malformed();
            int number=Integer.parseInt(attr(xml,"r"));
            if(number<=previous || number>1048576 || (previous==0 && number!=1)) throw malformed();
            previous=number;
            if(Set.of("true","1").contains(attr(xml,"hidden"))) throw invalid("请取消隐藏或筛选后再上传，第 "+number+" 行不可见");
            String[] cells=new String[HEADER.length];
            Arrays.fill(cells,"");
            int previousCol=-1;
            while(xml.hasNext()) {
                int part=next(xml);
                if(part==XMLStreamConstants.END_ELEMENT && xml.getLocalName().equals("row")) break;
                if(part!=XMLStreamConstants.START_ELEMENT) continue;
                String ref=attr(xml,"r");
                if(!xml.getLocalName().equals("c") || !ref.matches("[A-F]"+number))
                    throw invalid("第 "+number+" 行请只填写模板 A 至 F 列");
                int col=ref.charAt(0)-'A';
                if(col<=previousCol) throw malformed();
                previousCol=col;
                String type=attr(xml,"t");
                var text=value(xml,"c","inlineStr".equals(type)?"t":"v",number);
                cells[col]=switch(type) {
                    case "s" -> {
                        int i=Integer.parseInt(text);
                        if(i<0 || i>=shared.size()) throw malformed();
                        yield shared.get(i);
                    }
                    case "inlineStr","str","n","b","" -> text;
                    default -> throw invalid("第 "+number+" 行请按文本格式填写");
                };
            }
            if(number==1) {
                if(!Arrays.equals(HEADER,cells)) throw invalid("请保留模板首行和列顺序，依次为"+String.join("、",HEADER));
            } else if(!Arrays.stream(cells).allMatch(String::isBlank)) {
                if(rows.size()>=LIMIT) throw invalid("一次最多导入 "+LIMIT+" 人，请拆分后上传");
                rows.add(new Input(number,cells));
            }
        }
        if(rows.isEmpty()) throw invalid("第一张表中没有要导入的教职工");
        return rows;
    }

    private static String value(XMLStreamReader xml,String end,String tag,int row) throws XMLStreamException {
        var text=new StringBuilder();
        while(xml.hasNext()) {
            int event=next(xml);
            if(event==XMLStreamConstants.END_ELEMENT && xml.getLocalName().equals(end)) return text.toString();
            if(event!=XMLStreamConstants.START_ELEMENT) continue;
            switch(xml.getLocalName()) {
                case "f" -> throw invalid("第 "+row+" 行包含公式，请粘贴为文本后上传");
                case "si","c","row","rPh" -> throw malformed();
            }
            if(xml.getLocalName().equals(tag)) {
                text.append(xml.getElementText());
                if(text.length()>256) throw invalid("单元格文本过长，请检查模板内容");
            }
        }
        throw malformed();
    }
}
