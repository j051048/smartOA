// Embedded helpers keep the demo kit build offline and use the same readers as staff import and pre-review.
export const staffFixture = String.raw`
package cn.campus.office.platform;

import java.nio.file.*;
import java.util.*;
import cn.campus.office.platform.VoucherWorkbook.Sheet;

public class DemoWorkbook {
    public static void main(String[] args) throws Exception {
        var departments = new LinkedHashMap<String, StaffImportApi.Unit>();
        departments.put("TEACHING", new StaffImportApi.Unit(2, "教学部"));
        departments.put("FINANCE", new StaffImportApi.Unit(3, "财务处"));
        departments.put("OFFICE", new StaffImportApi.Unit(4, "校务办公室"));
        departments.put("AFFAIRS", new StaffImportApi.Unit(5, "总务处"));
        String[][] sample = {
            {"demo_teach", "演示教师甲", "TEACHING", "经办教师"},
            {"demo_head", "演示主任", "TEACHING", "部门负责人"},
            {"demo_fin", "演示财务", "FINANCE", "财务人员"},
            {"demo_lead", "演示分管", "TEACHING", "分管领导"},
            {"demo_school", "演示校长", "OFFICE", "校领导"},
            {"demo_other", "演示教师乙", "AFFAIRS", "经办教师"}
        };
        var target = Path.of(args[0]);
        if (args[1].equals("--build")) {
            var staff = new Sheet("教职工", StaffWorkbook.HEADER);
            for (var row : sample)
                staff.add(row[0],row[1],row[2],row[3],UUID.randomUUID().toString(),"否");
            var guide = new Sheet("填写说明","用途","仅限隔离演示库");
            guide.add("导入前","核对第三张表的四个部门编码。");
            guide.add("演示目的","上传到人员导入页，查看六行预检结果。");
            guide.add("账号安全","全员停用。不得启用或复用表中随机占位值。");
            guide.add("演示登录","使用演示环境单独分发的已有账号。");
            var codes = new Sheet("部门编码","部门编码","部门名称");
            departments.forEach((code,unit) -> codes.add(code,unit.name()));
            Files.write(target,VoucherWorkbook.pack(List.of(staff,guide,codes),"演示导入"));
        }
        var input = StaffWorkbook.read(Files.readAllBytes(target));
        var rows = StaffImportApi.validate(input,departments,Set.of());
        if (rows.size()!=sample.length) throw new AssertionError("人员行数不符");
        var seen = new HashSet<String>();
        for (int i=0;i<sample.length;i++) {
            var row = rows.get(i);
            var cells = input.get(i).cells();
            if (row.enabled() || !row.errors().isEmpty() || !Arrays.equals(Arrays.copyOf(cells,4), sample[i])
                || !seen.add(cells[4]) || !UUID.fromString(cells[4]).toString().equals(cells[4]))
                throw new AssertionError("演示人员格式或启用状态异常，行号 "+row.row());
        }
        if (StaffImportApi.validate(input,departments,Set.of("demo_teach")).getFirst().errors().isEmpty()
            || StaffImportApi.validate(input,Map.of(),Set.of()).stream().anyMatch(r -> r.errors().isEmpty()))
            throw new AssertionError("未拦截重复工号或未知部门");
    }
}
`

export const makePDFs = String.raw`
import sys
from pathlib import Path
from reportlab.pdfgen.canvas import Canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.lib.colors import HexColor
from services.risk.tests.digital_invoice_fixture import invoice_cells

pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
folder = Path(sys.argv[1])
files = sys.argv[2:]
def text(x,y,value,size=15,color='#173653'):
    c.setFont('STSong-Light', size)
    c.setFillColor(HexColor(color))
    c.drawString(x,y,value)
def band(y,h,color):
    c.setFillColor(HexColor(color))
    c.rect(0,y,915,h,stroke=0,fill=1)
def page(i):
    global c
    c = Canvas(str(folder/files[i]), pagesize=(915,480), invariant=1)
    c.setTitle('知行校园 / '+files[i][:-4])
    c.setAuthor('教学演示')
    band(471,9,'#007E78')
    band(0,56,'#E6F6F3')
    text(31,21,'知行校园      /      教学演示      ·      合成样本      ·      无效凭据，禁止报销',14,'#00716B')
    text(800,21,'DEMO    /    0'+str(i+1),13,'#00716B')
for i in range(2):
    page(i)
    band(279,32,'#EBF1F6')
    band(80,38,'#F4F7FB')
    replacements = {
        '教学样例（测试用）':'教学演示（无效凭据）',
        '名称：示范实验学校':'名称：示范学校',
        '*生活服务*教学设备':'*办公用品*打印纸' if not i else '*办公用品*档案盒',
        '批':'包' if not i else '个', '1':'2' if not i else '5',
        '2475.24752475248':'50.00' if not i else '10.00',
        '1%':'13%', '2475.25':'100.00' if not i else '50.00', '24.75':'13.00' if not i else '6.50',
        '价税合计（大写）贰仟伍佰圆整':'价税合计（大写）壹佰壹拾叁圆整' if not i else '价税合计（大写）伍拾陆圆伍角',
        '（小写）￥2500.00':'（小写）￥113.00' if not i else '（小写）￥56.50',
    }
    for x,y,value in invoice_cells('2690000000099900000'+str(i+1)):
        if y in (245,34): continue
        if value.startswith('￥'): value = '￥'+replacements[value[1:]]
        text(479 if x==420 else x,y,replacements.get(value,value),19 if x==335 else 13,'#00716B' if x==31 else '#173653')
    c.save()

for i in range(2,7):
    page(i)
    title,date,buyer,seller,amount=[
        ('物资签收单','签收日期：2026年12月30日','购货单位','供货单位','合计金额'),
        ('物资签收单','签收日期：2026年12月30日','购货单位','供货单位','合计金额'),
        ('办公用品采购合同','签订日期：2026年12月22日','采购单位','供应商','合同总金额'),
        ('采购审批单','审批日期：2026年12月21日','采购单位','供应商','审批金额'),
        ('校务会议纪要','会议日期：2026年12月18日','采购单位','供应商','议定金额')
    ][i-2]
    text(36,430,title,25)
    text(36,394,date)
    band(340,42,'#EBF1F6')
    text(36,355,buyer+'：示范学校')
    text(491,355,seller+'：示例商贸部')
    if i<=3:
        text(36,307,'单据编号：QS-DEMO-0'+str(i-1))
        for y,cols in [(262,('品名','数量','单价','金额')),(217,('打印纸','2','56.50','113.00')),
                       (172,('档案盒','5','11.30','56.50') if i==2 else ('档案盒','4','11.30','45.20'))]:
            if y==262: band(250,40,'#F1F7FA')
            for x,label in zip((36,348,530,753),cols): text(x,y,label)
    else:
        text(36,291,'项目名称：教学部办公用品采购',18)
        text(36,234,'采购清单含打印纸两包、档案盒五个，单价均含税。')
        text(36,182,{
             4:'供货方须在约定日期交货，采购方验收合格后支付货款。',
             5:'同意教学部在项目经费范围内采购，交货后核对实收数量。',
             6:'经讨论同意采购，由教学部负责清点、验收和办理报账。'
        }[i])
    text(36,98,amount+'：'+('158.20' if i==3 else '169.50')+'元',19,'#00716B')
    c.save()
`

export const verifyPDFs = String.raw`
import sys
from pathlib import Path
from services.risk.recognize import recognize_bytes
from services.risk.joint_worker import report
from services.risk.finance_worker import analyse
amounts = []
for i,name in enumerate(sys.argv[2:]):
    data = (Path(sys.argv[1])/name).read_bytes()
    doc = recognize_bytes(data)
    joint = report(data,doc['engine'],doc['pages'])['fields']
    expected = ['invoice','invoice','receipt','receipt','contract','approval','minutes'][i]
    amount = [11300,5650,16950,15820,16950,16950,16950][i]
    date = '2026-12-'+['29','29','30','30','22','21','18'][i]
    got = tuple(joint.get(k) for k in ('kind','amountCents','buyer','seller','date'))
    assert got == (expected,amount,'示范学校','示例商贸部',date), (name,got)
    assert not joint['notices'] and len(doc['pages'])==1 and doc['pages'][0]['method']=='text', name
    assert {e['field'] for e in joint['evidence'] if e['box'] and e['page']==1} >= {
        'kind','buyer','seller','amountCents','date'}, name
    amounts.append(joint['amountCents'])
    if i>3: continue
    f = analyse(doc,'voucher' if i<2 else 'receipt')
    assert f['kind']==expected and f['totalCents']==amount and not f['issues'], (name,f.get('issues'))
    assert f['buyer']=='示范学校' and f['seller']=='示例商贸部' and all(e['box'] for e in f['evidence']), name
    items = [(l['name'],l['quantity'],l['amountCents']) for l in f['lines']]
    if i<2:
        assert (f['number'],f['invoiceCode'])==('2690000000099900000'+str(i+1),None), name
        assert f['netCents']+f['taxCents']==amount and f['taxCents']==[1300,650][i]
        assert items == [[('打印纸','2',10000)],[('档案盒','5',5000)]][i], (name,items)
    else:
        assert items==[('打印纸','2',11300),('档案盒','5',5650) if i==2 else ('档案盒','4',4520)], (name,items)
assert len(amounts)==7 and sum(amounts[:2])==amounts[2] and amounts[2]-amounts[3]==1130
`
