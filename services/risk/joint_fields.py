"""Supplemental facts from original lines, never from a filename or declared kind.

Uses Nexus Kuaiji intelligence/checks.field_money_in_quote and ocr._binding's
label, ambiguity and source rules. Invoice fields follow Nexus Command's
InvoiceOCRTool, with the same cent conversion and row geometry as finance_fields.
"""
from collections import defaultdict
from datetime import date
import re

from .contract_agent import SCHOOL, _compact, table_party
from .finance_fields import MAX_CENTS, MIN_SCORE, NUM, Row, _box, _layout_rows, _money, _rows, invoice_conflict
from .recognize import RecognitionError


# Entire headings only. A contract can require an invoice, an approval or a receipt.
TITLES = {
    "invoice": r"发票",
    "receipt": r"签收单|签收表|验收单|验收表|收货单|送货单|入库单|领用单|签收清单|收货确认单",
    "contract": r"合同书?|采购协议书?|购销协议书?|服务协议书?",
    "approval": r"采购(?:申请)?(?:审批|申请|审核|批准|立项)(?:单|表|书)|事前申请[单表]|经费审批单",
    "minutes": r"会议纪要|会议决议|会议记录|办公会纪要|党委会纪要|校务会纪要",
}
HEADING = {k: re.compile(rf"[\u3400-\u9fffA-Za-z0-9()·-]{{0,48}}?(?:{v})(?:\([^()]{{1,20}}\)|[ABC])?")
           for k, v in TITLES.items()}
# A stamp can obscure the end of "电子发票". Require the intact subtype and
# a complete 20-digit labelled number on the same row for this OCR fallback.
STAMPED_INVOICE = re.compile(r"(?:电子|数电)发[\u3400-\u9fffA-Za-z]{0,5}\((?:增值税)?(?:普通|专用)发票\)")
REFERENCE = re.compile(r"提供|附上|开具|须|应当|包含|提交|上传|参见|依据|见附件|签署|同意|签订|复核|支付|查验|审议|作废|红字|清单如下")
DATE_KEYS = {
    "invoice": "开票日期 填开日期 填开时间",
    "receipt": "签收日期 验收日期 收货日期 入库日期 签收时间 验收时间",
    "contract": "签订日期 签署日期 签约日期 合同日期 签订时间 签署时间 合同签订日期 合同签署日期",
    "approval": "审批日期 批准日期 核准日期 审批时间 批准时间 通过日期 审批通过日期 审批通过时间 采购审批日期",
    "minutes": "会议日期 会议时间 召开日期 召开时间 开会时间 时间",
}
TOTAL_KEYS = {
    "invoice": "价税合计 含税金额 含税总额",
    "receipt": "签收金额 验收金额 收货金额 实收金额 合计金额 金额合计 总金额 合计 总计",
    "contract": "合同总金额 合同总价 合同总价款 合同金额 合同总额 合同价款 合同款总额 合同含税总价 合同含税总额 合同含税金额 价税合计",
    "approval": "审批金额 批准金额 核准金额 审定金额 采购金额 成交金额 采购总金额 采购总额 申请金额 采购审批金额",
    "minutes": "议定金额 决议金额 审议金额 同意金额 批准金额 采购金额 成交金额 中标金额 采购总金额 采购总额 会议批准金额",
}
CEILINGS = set("预算 采购预算 项目预算 预算金额 预算总额 采购预算金额 预算上限 采购限额 预算限额 最高限价 批准上限 审批上限 金额上限 审批金额上限 采购预算上限 采购金额上限".split())
LIMIT = r"(?:不超过|不得超过|不高于|最高为|上限为?|控制在)"
CASH = re.compile(
    rf"(?:\((?:大写|人民币|元|含税)\))?(?:人民币)?(?:[壹贰叁肆伍陆柒捌玖拾佰仟万亿圆元角分零整]+)?"
    rf"(?:\(小写\)|小写)?[:为是]?(?P<limit>{LIMIT})?(?:人民币|RMB|CNY)?¥?(?P<n>{NUM})(?P<unit>万元?|元)?(?:整|以内)?"
)
CALENDAR = re.compile(r"([0-9]{4})[年./-]([0-9]{1,2})[月./-]([0-9]{1,2})日?(?:(?:[上下]午|T)?[0-2]?[0-9]:[0-5][0-9])?")
BUY = set("采购人 采购单位 采购方 购买方 买方 购方 收货方 收货单位 签收单位 验收单位 购货单位 需方 购货方 申请单位".split())
SELL = set("销售方 销方 卖方 供应商 供货单位 供货方 供方 供货商 中标单位 中标供应商 成交供应商 成交单位 开票单位 供应单位 供应方".split())
SIDES = {"甲方", "乙方"}
PARTIES = BUY | SELL | SIDES
OTHER = set("税号 纳税人识别号 地址 电话 联系人 统一社会信用代码 开户行 法定代表人 项目名称 会议地点 地点 主持人".split())
DISPLAY = {"amountCents": "金额", "date": "日期", "buyer": "采购方", "seller": "供应方"}
BOUNDARY = re.compile(r"(?<![0-9]),|,(?![0-9])|[;。；|]")
NAME = re.compile(r"[\w()·&\-]{2,100}")


def _labels(kind):
    # Longer labels first. Never take a number from an adjacent column.
    labels = set(DATE_KEYS[kind].split()) | set(TOTAL_KEYS[kind].split()) | PARTIES | OTHER
    if kind in ("approval", "minutes"):
        labels |= CEILINGS
    return re.compile("|".join(sorted(labels, key=len, reverse=True)))


LABELS = {kind: _labels(kind) for kind in TITLES}


def _parts(kind, row):
    # Keep digit gaps distinct. OCR columns "200 300" cannot become 200300.
    text = re.sub(r"(?<=[0-9])\s+(?=[0-9]{1,2}:)", "T", row.text)
    text = re.sub(r"(?<=[0-9])\s+(?=[0-9])", "?", text)
    if kind == "contract":
        text = re.sub(r"^(?:第[一二三四五六七八九十0-9]{1,4}条|[0-9]{1,3}[、.])\s*(?=合同)", "", text)
    for segment in BOUNDARY.split(_compact(text)):
        found = [m for m in LABELS[kind].finditer(segment)
                 if (m.start() == 0 or segment[m.start()-1] != "("
                     and (segment[m.end():].startswith((":", "名称:", "信息:", "信息名称:"))
                          or m[0] in OTHER))]
        for i, match in enumerate(found):
            if not i and segment[:match.start()] not in ("", "本次", "本项目", "该项目", "会议", "会议决定", "会议同意"):
                continue
            end = found[i+1].start() if i+1 < len(found) else len(segment)
            yield match[0], segment[match.end():end]


def _name(label, tail):
    roles = {label}
    if other := re.match(r"\(([^()]{1,12})\)", tail):
        if other[1] not in PARTIES:
            return None
        roles.add(other[1])
        tail = tail[other.end():]
    if not re.match(r"^(?:单位)?(?:信息)?:?(?:名称)?[:为系是=]", tail):
        return None
    value = re.sub(r"^(?:单位)?(?:信息)?:?(?:名称)?[:为系是=]", "", tail)
    if (not NAME.fullmatch(value) or not re.search("[一-鿿A-Za-z]", value)
            or re.match(r"^(?:应|须|负责|不得|有权|支付|承诺|在|确认|签|盖章|名称|未定|待定|无$|待确认)", value)):
        return None
    if roles & BUY and roles & SELL:
        return None
    return ("buyer" if roles & BUY else "seller" if roles & SELL else label), value


def _cash(tail):
    match = CASH.fullmatch(tail)
    if not match:
        return None
    cents = _money(match["n"])
    if cents is None:
        return None
    if match["unit"] in ("万元", "万"):
        cents *= 10_000
    return (cents, bool(match["limit"]) or tail.endswith("以内")) if 0 < cents <= MAX_CENTS else None


def _read(kind, rows, notices):
    options = defaultdict(dict)
    for row in rows:
        if kind == "contract" and (trading := table_party(row.raw)):
            _, role, value = trading
            options["buyer" if role in BUY else "seller"][value] = row
            continue
        for label, tail in _parts(kind, row):
            if label in PARTIES:
                if party := _name(label, tail):
                    field, value = party
                    options[field][value] = row
            elif label in DATE_KEYS[kind].split():
                match = CALENDAR.fullmatch(tail.lstrip(":=为"))
                try:
                    value = date(*map(int, match.groups())).isoformat() if match else None
                except ValueError:
                    value = None
                options["date"][value] = row
            elif label not in OTHER:
                if kind == "contract":
                    # A written-out amount is part of the same quotation. Do not
                    # discard any second numeric amount or payment condition.
                    tail = re.sub(r"(?<=元)\(大写:?(?:人民币)?[零壹贰叁肆伍陆柒捌玖拾佰仟万亿圆元角分整正]{2,40}\)$", "", tail)
                amount = _cash(tail.lstrip(":=为"))
                limited = label in CEILINGS or bool(amount and amount[1])
                options["limit" if limited else "amountCents"][amount[0] if amount else None] = row
    if kind == "contract" and (options["甲方"] or options["乙方"]):
        # Reuse contract_agent._identity's unique-school heuristic only for unlabelled sides.
        if all(len(options[s]) == 1 for s in SIDES) and not (options["buyer"] or options["seller"]):
            schools = [side for side in SIDES for name in options[side]
                       if SCHOOL.search(name) and not re.search(r"公司|企业|商行|经营部|事务所", name)]
            if len(schools) == 1:
                for side in SIDES:
                    options["buyer" if side in schools else "seller"] = options[side]
                notices.append("合同未明示采购角色，按唯一校名推测采购方，请核实。")
            else:
                notices.append("无法确定甲乙方的采购角色，请人工核对。")
        elif not (options["buyer"] and options["seller"]):
            notices.append("合同甲乙方角色不完整，请人工核对。")
    limited = bool(options["limit"] and not options["amountCents"])
    if limited:
        options["amountCents"] = options["limit"]
    elif options["limit"]:
        notices.append("同时存在预算和交易金额，已按交易金额比对，请另核预算。")
    return options, limited


def _source(field, row):
    if not row.box or not 0 <= row.score <= 1 or len(row.raw) > 2000:
        raise RecognitionError("invalid_evidence")
    return {"field": field, "text": row.raw, **row.location()}


def _untitled_invoice(rows):
    # A seal may hide the centered heading. A reference number alone, or a
    # clause asking for an invoice, is never enough to establish the kind.
    if len(rows) < 4:
        return False
    number, issued = rows[:2]
    if not all(row.score >= MIN_SCORE and row.box and row.box[0] >= .5 and row.box[3] <= .25
               for row in (number, issued)):
        return False
    if not re.fullmatch(r"发票号码:?[0-9]{20}", _compact(number.text)):
        return False
    if not re.fullmatch(r"开票日期:?[0-9]{4}年[0-9]{1,2}月[0-9]{1,2}日", _compact(issued.text)):
        return False
    labels = [_compact(row.text) for row in rows[2:] if row.score >= MIN_SCORE]
    return (any(s.startswith("购买方信息销售方信息") for s in labels[:8])
            and any(s.startswith("价税合计(大写)") and "(小写)" in s for s in labels)
            and not any(re.search(r"作废|红字|红冲", row.text) for row in rows))


def _invoice_parties(pages):
    # Joint verification binds a quote to its *whole original line*. Use the
    # voucher reader's two-column interpretation only for matching the names.
    for page in pages:
        for part in _layout_rows(page):
            if not part.reading:
                continue
            line = page["lines"][part.line - 1]
            default = 1 if page["method"] == "text" else 0
            yield Row(part.page, line["text"], float(line.get("confidence", default)), part.line,
                      _box(line.get("box")), reading=part.reading)


def extract(pages):
    """Return at most one source per unambiguous field, scoped to this original."""
    rows, headings, notices = [], {}, []
    for n, page in enumerate(pages, 1):
        if page["page"] != n:
            raise RecognitionError("invalid_evidence")
        if not page["lines"]:
            notices.append(f"第 {n} 页未识别到文字，请核实原件。")
        default = 1 if page["method"] == "text" else 0
        for i, line in enumerate(page["lines"], 1):
            row = Row(n, line["text"], float(line.get("confidence", default)), i, _box(line.get("box")))
            rows.append(row)
            heading = _compact(row.text)
            if len(heading) > 80 or REFERENCE.search(heading):
                continue
            # Digital invoices often print the number on the title's baseline.
            # Keep the complete original row as evidence for the material kind.
            title = re.sub(r"发票号码:?[0-9]{20}$", "", heading)
            if title != heading and (HEADING["invoice"].fullmatch(title)
                                     or page["method"] == "ocr" and STAMPED_INVOICE.fullmatch(title)):
                headings.setdefault("invoice", row)
            for kind, pattern in HEADING.items():
                if pattern.fullmatch(heading) or any(pattern.fullmatch(part) for part in re.split("[和与及、+]", heading)):
                    headings.setdefault(kind, row)
    if len(pages) == 1 and pages[0]["method"] == "ocr" and _untitled_invoice(rows):
        headings.setdefault("invoice", rows[0])
    result = dict(kind="unknown", amountCents=None, limit=False, date=None, buyer=None, seller=None,
                  notices=notices, evidence=[])
    if len(headings) != 1:
        notices.append("检测到多类材料，请分开提交并核对原件。" if headings else "未识别到明确材料标题，请核对原件。")
        return result
    kind, title = next(iter(headings.items()))
    result["kind"] = kind
    result["evidence"].append(_source("kind", title))
    if kind == "invoice":
        conflict = invoice_conflict(row for page in pages for row in _rows(page))
        if conflict:
            notices.append(conflict[1])
            return result
        # Adjacent OCR cells sometimes both contain the closing parenthesis.
        # Normalize just the label for parsing. Source text and bounds stay intact.
        for i, row in enumerate(rows):
            if pages[row.page - 1]["method"] == "ocr" and row.score >= MIN_SCORE and "(小写)" in row.text:
                reading = re.sub(r"^(价税合计\s*\(大写\))\s*\)", r"\1", row.text)
                if reading != row.text:
                    rows[i] = Row(row.page, row.raw, row.score, row.line, row.box, reading=reading)
        rows.extend(_invoice_parties(pages))
    options, result["limit"] = _read(kind, rows, notices)
    for field, label in DISPLAY.items():
        values = options[field]
        if not values:
            continue
        if len(values) != 1 or None in values:
            notices.append(f"{label}存在歧义或格式异常，请对照原件核对。")
            continue
        value, row = next(iter(values.items()))
        result[field] = value
        result["evidence"].append(_source(field, row))
    if result["amountCents"] is None:
        result["limit"] = False
    if any(e["confidence"] < MIN_SCORE for e in result["evidence"]):
        notices.append("部分原文识别置信度较低，请对照原件核实。")
    return result
