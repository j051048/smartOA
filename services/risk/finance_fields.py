"""Read one document from ordered local OCR or PDF text lines.

Adapted from nexus-ai-kuaiji/nexus_backend/app (also in vendor/nexus/reference):
intelligence/checks.py (longest labels, field boundaries, extraction_checks),
models.py (page and quote), ocr.py (_binding), accounting/invariants.py (cents).
The Chinese invoice fields follow nexus-ai-command/nexus_backend/app/tools/
finance_tools.py::InvoiceOCRTool. No network, model or accounting writes.
"""

import math
import re
import unicodedata
from dataclasses import dataclass, replace
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, localcontext
from functools import cached_property

MIN_SCORE = 0.85  # nexus-ai-kuaiji intelligence/provider.py paddle_min_score
MAX_ROWS = 500
MAX_CENTS = 999_999_999_999
INTEGER = r"(?:0|[1-9][0-9]{0,9}|[1-9][0-9]{0,2}(?:,[0-9]{3}){1,3})"
NUM = INTEGER + r"(?:\.[0-9]{1,8})?"
PRICE = INTEGER + r"(?:\.[0-9]{1,16})?"
QUANTITY = INTEGER + r"(?:\.[0-9]{1,12})?"
MONEY = re.compile(r"(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,2})?")
VALUE = re.compile(rf"(?<![.\w,+-]){NUM}(?![.0-9a-zA-Z,%])", re.ASCII)
UNIT = (r"(?:批|台|个|盒|套|件|本|包|箱|支|张|把|条|册|组|瓶|双|米|袋|只|份|人|次|公斤|千克|kg|"
        r"项|场|卷|桶|块|根|台班|人次|天|人天|课时|小时|平方米|立方米)")
PREFIX = r"\s*[:=]?\s*(?:人民币|RMB|CNY)?\s*[¥]?\s*"
INVOICE = re.compile(r"电子发票|普通发票|专用发票|增值税发票|数电发票|^发票(?:$|[(:])")
RECEIPT = re.compile(r"签收单|签收表|验收单|验收表|收货单|送货单|入库单|领用单|签收清单|收据")
INVOICE_NO = r"发票号码|发票号|票据号码|票据号"
RECEIPT_NO = r"(?:签收单|签收|验收单|入库单|送货单|收货单|收据|单据|单)(?:编号|号码|号)|单号"
NUMBER = re.compile(rf"({INVOICE_NO}|发票代码|{RECEIPT_NO}|^(?:编号|号码))\s*[:#]?\s*"
                    r"([0-9](?:[ \t]?[0-9]){2,19}|[A-Za-z0-9][A-Za-z0-9_/-]{2,63})"
                    r"(?![A-Za-z0-9_/-]|[ \t]+[0-9])")
DATE = re.compile(r"(开票日期|签收日期|验收日期|(?<![\u3400-\u9fff])日期)\s*:?\s*"
                  r"([0-9]{4}\s*[年./-]\s*[0-9]{1,2}\s*[月./-]\s*[0-9]{1,2}(?:\s*日)?)(?![0-9])")
PARTY_LABEL = r"(?:购买方|购方|购货单位|销售方|销方|开票单位|供货单位|供应商)"
PARTY_PREFIX = r"(?:信息)?\s*:?\s*(?:名称\s*:?\s*)?"
PARTY = re.compile(rf"({PARTY_LABEL})(?>{PARTY_PREFIX})([^:;,\n]{{2,100}}?)"
                   rf"(?=\s*(?:$|{PARTY_LABEL}|纳税人|统一社会信用|税号|地址|电话|开户行|[;,]))")
GROSS = ("价税合计", "含税金额", "总金额", "合计金额", "金额合计", "实付金额", "总计", "小写")
NET = ("不含税金额", "未税金额", "金额(不含税)", "金额(未税)", "不含税合计", "未税合计", "金额")
TAX = ("税额合计", "合计税额", "税额", "税金")
LABEL = re.compile("|".join(re.escape(s) for s in sorted((*GROSS, *NET, *TAX, "合计"), key=len, reverse=True)))
ITEM_LABEL = re.compile(r"(?:数量|单价|金额|小计|税率|税额)(?:\(元\))?")
HEAD = re.compile(r"(?:序号|项目名称|商品名称|货物名称|名称|品名|规格型号|规格|型号|单位|"
                  r"数量|单价|金额|税率(?:/征收率)?|税额|备注)(?:\(元\))?")


@dataclass(frozen=True)
class Row:
    page: int
    raw: str
    score: float
    line: int
    box: tuple[float, float, float, float] | None
    reading: str | None = None  # layout-aware reading order, never substituted in the evidence

    def location(self):
        return {"page": self.page, "line": self.line, "box": list(self.box) if self.box else None,
                "confidence": self.score}

    @cached_property
    def text(self):
        text = unicodedata.normalize("NFKC", self.reading or self.raw).replace("−", "-")
        text = re.sub(r",(?![0-9])", ";", text)
        # Preserve the table's unit column even when both adjacent cells are Chinese.
        return re.sub(rf"(?<=[\u3400-\u9fff])\s+(?!{UNIT}\s*[0-9])(?=[\u3400-\u9fff])", "", text)

    def join(self, other, separator="\n"):
        # Keep the original fragments and use the weakest score (ocr._binding).
        a, b = self.box, other.box
        merged = None if not a or not b else (min(a[0], b[0]), min(a[1], b[1]),
                                              max(a[2], b[2]), max(a[3], b[3]))
        return Row(self.page, self.raw + separator + other.raw, min(self.score, other.score), self.line, merged)

    def quote(self, value):
        """Locate source characters even when OCR spaced the letters of a name."""
        if value in self.raw:
            return value
        source = unicodedata.normalize("NFKC", self.raw)
        if len(source) != len(self.raw):
            return None
        pattern = r"\s*".join(map(re.escape, re.sub(r"\s+", "", value)))
        match = re.search(pattern, source)
        return self.raw[match.start():match.end()] if match else None


def _box(values):
    # PP-OCR polygons can cross a paper edge. Match contract_worker clipping,
    # but never invent a position for missing, reversed or zero-area bounds.
    if (not isinstance(values, (list, tuple)) or len(values) != 4 or
            any(type(v) not in (float, int) or not math.isfinite(v) for v in values)):
        return None
    x1, y1, x2, y2 = (max(0.0, min(1.0, v)) for v in values)
    return (x1, y1, x2, y2) if x1 < x2 and y1 < y2 else None


def _cell_group(cells):
    row = cells[0]
    for c in cells[1:]:
        row = row.join(c, " ")
    return row


def _layout_rows(page):
    """Use opposite halves of a VAT invoice header, never infer a role from one bare name."""
    default = 1.0 if page["method"] == "text" else 0.0
    header = False
    for n, line in enumerate(page["lines"], 1):
        for part in line["text"].splitlines():
            if not part.strip():
                continue
            row = Row(page["page"], part.strip(), float(line.get("confidence", default)), n, _box(line.get("box")))
            if INVOICE.search(row.text) or re.search(r"发票号码\s*:?\s*[0-9]{20}", row.text):
                header = True
            if re.search("项目名称|单价|价税合计", row.text):
                header = False
            if not header:
                yield row
                continue
            cells = line.get("cells", [])
            if cells and " ".join(c["text"] for c in cells) == row.raw:
                cells = [Row(row.page, c["text"], c["confidence"], n, _box(c["box"])) for c in cells]
            else:
                cells = []
            # Numbers alongside a large title should highlight only the number's block.
            split = next((i for i, c in enumerate(cells) if re.match("发票号码|发票代码|开票日期", c.text)), 0)
            if split and any(INVOICE.search(c.text) for c in cells[:split]):
                yield _cell_group(cells[:split])
                yield _cell_group(cells[split:])
                continue
            if row.text.count("名称") != 2 or re.search(PARTY_LABEL, row.text):
                yield row
                continue
            if cells and all(c.box for c in cells):
                # Short vertical labels such as 购 and 销 may be grouped with either name.
                cells = [c for c in cells if not (c.text in "购买销售方信息" and
                         (c.box[0] < .04 or .46 <= c.box[0] <= .53))]
                groups = ([c for c in cells if c.box[0] < .5], [c for c in cells if c.box[0] >= .5])
                sides = [_cell_group(group) for group in groups if group]
                if len(sides) == 2 and all(re.match(r"^[购买销售方信息]?名称\s*:?", s.text) for s in sides):
                    for role, side in zip(("购买方", "销售方"), sides):
                        yield replace(side, reading=role + side.text[side.text.index("名称"):])
                    continue
            elif re.fullmatch(r"名称\s*:.{2,100}?名称\s*:.{2,100}", row.text):
                # Some OCR engines return both sides as a single block.
                left, right = row.text[2:].split("名称")
                yield replace(row, reading=f"购买方名称{left} 销售方名称{right}")
                continue
            yield row


def _continuation(row, following):
    """Only a nearby left-column fragment can extend a wrapped service description."""
    a, b = row.box, following.box
    return (a and b and abs(a[0] - b[0]) <= .035 and b[2] <= .29
            and 0 <= b[1] - a[1] <= (a[3] - a[1]) * 2.3
            and re.match(r"^\*[^*]+\*\S+\s", row.text) and "%" in row.text
            and (re.fullmatch(r"[\u3400-\u9fffA-Za-z()、及/-]{1,48}", following.text)
                 or (row.text.split()[0].count("*") % 2 == 1
                     and re.fullmatch(r"[\u3400-\u9fffA-Za-z()、及/-]{1,32}\*[\u3400-\u9fffA-Za-z()、及/-]{1,48}", following.text)))
            and not re.search("合计|备注|名称|开票|税额|发票|收款|签收|金额", following.text))


def _rows(page):
    """Fold native PDF cells split across lines, never across page boundaries."""
    rows = list(_layout_rows(page))
    i = 0
    while i < len(rows):
        row = rows[i]
        i += 1
        if HEAD.fullmatch(row.text):
            while i < len(rows) and HEAD.fullmatch(rows[i].text) and len(row.raw) < 128:
                row = row.join(rows[i])
                i += 1
        if i < len(rows) and re.fullmatch(rf"{PARTY_LABEL}{PARTY_PREFIX}", row.text):
            # A blank buyer heading must never consume the seller or a table header.
            if (not re.match(rf"{PARTY_LABEL}|{INVOICE_NO}|发票代码|日期|开票日期|签收日期|验收日期", rows[i].text)
                    and not HEAD.fullmatch(rows[i].text) and not ITEM_LABEL.search(rows[i].text)):
                row = row.join(rows[i])
                i += 1
        elif (i < len(rows) and INVOICE.search(row.text)
              and re.search(rf"(?:{INVOICE_NO})\s*:?\s*$", row.text)
              and re.fullmatch(r"(?:[0-9]\s*){8}(?:(?:[0-9]\s*){12})?", rows[i].text)):
            row = row.join(rows[i])
            i += 1
        elif i < len(rows) and re.fullmatch(
            rf"(?:{INVOICE_NO}|发票代码|{RECEIPT_NO}|编号|开票日期|签收日期|验收日期|"
            rf"{LABEL.pattern})(?:\(小写\))?\s*:?\s*¥?", row.text
        ):
            row = row.join(rows[i])
            i += 1
        if i < len(rows) and row.text.startswith("合计") and re.fullmatch(rf"¥?\s*{NUM}", rows[i].text):
            row = row.join(rows[i])
            i += 1
        # A product name may precede standalone quantity, price, amount and VAT cells.
        if i < len(rows) and not re.search(r"[:¥]|合计|总计|单价|发票|签收单", row.text):
            if re.fullmatch(UNIT, rows[i].text):
                row = row.join(rows[i])
                i += 1
            end = i
            while end < min(i + 5, len(rows)) and re.fullmatch(rf"¥?\s*{PRICE}[%元]?", rows[end].text):
                end += 1
            if end - i >= 3:
                for cell in rows[i:end]:
                    row = row.join(cell)
                i = end
        while i < len(rows) and len(row.raw) < 400 and not re.search(
            r"金额|合计|日期|发票|编号|签收单", row.text
        ):
            next_field = re.match(r"(数量|单价|金额|小计)(?:\(元\))?\s*:?\s*¥?\s*[0-9]", rows[i].text)
            if not next_field or next_field[1] in row.text:
                break
            if next_field[1] in ("金额", "小计") and not re.search(r"数量|单价", row.text):
                break
            row = row.join(rows[i])
            i += 1
        if i < len(rows) and _continuation(row, rows[i]):
            name, rest = row.text.split(maxsplit=1)
            row = replace(row.join(rows[i]), reading=name + rows[i].text + " " + rest)
            i += 1
        yield row


def _money(value):
    """money_to_cents with the risk service limit and null for unreadable fields."""
    value = value.replace(",", "")
    if not MONEY.fullmatch(value):
        return None
    whole, _, fraction = value.partition(".")
    cents = int(whole) * 100 + int(fraction.ljust(2, "0"))
    return cents if cents <= MAX_CENTS else None


def invoice_conflict(rows):
    """A repeated header can be a continuation. Two complete forms cannot share one amount."""
    numbers, codes = [], set()
    titles = totals = small_totals = 0
    for row in rows:
        text = row.text
        titles += bool(INVOICE.search(text))
        totals += sum(text.count(label) for label in ("价税合计", "含税总额"))
        small_totals += text.count("小写")
        for label, value in NUMBER.findall(text):
            value = re.sub(r"\s+", "", value)
            if label == "发票代码" and re.fullmatch(r"[0-9]{10}(?:[0-9]{2})?", value):
                codes.add(value)
            elif re.fullmatch(INVOICE_NO, label):
                numbers.append(value)
    if len(set(numbers)) > 1 or len(codes) > 1:
        return "multiple_invoices", "同一附件有不同发票号码或代码，请每张发票单独上传后再合并报账。"
    # 大写、小写 can be printed on separate lines on one form.
    if max(totals, small_totals) > 1:
        if len(numbers) > 1:
            return "duplicate_invoice_copy", "同一附件疑似重复放入同一张发票，请核对并保留一份完整原件。"
        if titles > 1:
            return "multiple_invoices", "同一附件有多组发票抬头及合计，请每张发票单独上传后再合并报账。"
    return None


def _rounded(value):
    return int(value.to_integral_value(rounding=ROUND_HALF_UP))


def _line_cents(quantity, price):
    # Multiply before rounding. VAT invoices often carry long tax-exclusive prices.
    with localcontext() as context:
        context.prec = 60
        return _rounded(Decimal(quantity.replace(",", "")) * Decimal(price.replace(",", "")) * 100)


def _verified_columns(quantity, price, net, rate, tax):
    if not (re.fullmatch(QUANTITY, quantity) and re.fullmatch(PRICE, price)
            and re.fullmatch(rf"{NUM}%", rate) and re.fullmatch(NUM, net) and re.fullmatch(NUM, tax)):
        return False
    amount, percent = _money(net), Decimal(rate[:-1].replace(",", ""))
    return (amount and percent <= 100 and _line_cents(quantity, price) == amount
            and _rounded(percent * amount / 100) == _money(tax))


def _restore_rate(text, columns):
    """Restore joined invoice columns only when one reading passes both arithmetic checks."""
    if columns != ["数量", "单价", "金额", "税率", "税额"] or "%" not in text:
        return text
    split = re.sub(r"(?<=[0-9])\s+%", "%", text)
    split = re.sub(r"(?<=%)(?=[0-9])", " ", split)
    parts = split.split()
    if len(parts) < 5:
        return text
    # The left part may still contain the price. Its last two digits must
    # be the fen of the printed net amount before the percentage.
    joined = re.fullmatch(rf"([0-9.,]{{1,56}}\.[0-9]{{2}})({NUM})%", parts[-2])
    if joined:
        parts[-2:-1] = [joined[1], joined[2] + "%"]
    # With one missing boundary after an explicit unit, test both possible
    # columns. E.g. "公斤 2.550.00 125.00" or "公斤 2.5 50.00125.00".
    if re.fullmatch(UNIT, parts[-5]):
        left, right, rate, tax = parts[-4:]
        candidates = []
        for index, cell in enumerate((left, right)):
            if not re.fullmatch(r"[0-9.,]{2,56}", cell):
                continue
            for i in range(1, len(cell)):
                values = [left, right, rate, tax]
                values[index:index + 1] = [cell[:i], cell[i:]]
                if _verified_columns(*values):
                    candidates.append(values)
        if len(candidates) != 1:
            return None
        parts[-4:] = candidates[0]
    elif split == text and not joined:
        return text
    elif not _verified_columns(*parts[-5:]):
        return None
    return " ".join(parts)


def _item(text, columns):
    """Parse labelled items and aligned cells without deriving missing prices."""
    labels = list(ITEM_LABEL.finditer(text))
    if any(m[0].startswith(("数量", "单价")) for m in labels):
        if not re.search(r"[0-9]", text[labels[0].end():]):
            return None
        name, cells = text[:labels[0].start()], {}
        for i, label in enumerate(labels):
            end = labels[i + 1].start() if i + 1 < len(labels) else len(text)
            match = re.match(rf"{PREFIX}({PRICE})(?![.0-9a-zA-Z,])", text[label.end():end])
            key = label[0][:2]
            cells["金额" if key == "小计" else key] = match[1] if match else ""
    elif labels or re.search(r"合计|总计|小写|日期|编号|发票|电话|税号|签收人", text):
        return None
    else:
        # Currency marks also delimit cells when OCR drops spaces.
        separated = re.sub(rf"(?<=[\u3400-\u9fff])({NUM}{UNIT})(?=\s|¥)", r" \1", text)
        parts = re.sub(r"[|¥]", " ", separated).split()
        keys = columns or (["数量", "单价", "金额", "税率", "税额"] if "%" in text else ["数量", "单价", "金额"])
        if len(parts) <= len(keys):
            return None
        name = " ".join(parts[:-len(keys)])
        cells = dict(zip(keys, parts[-len(keys):]))
        if "数量" in cells:
            cells["数量"] = re.sub(rf"{UNIT}$", "", cells["数量"])
        if not re.search(r"[A-Za-z\u3400-\u9fff]", name):
            return None
        if not columns and not all(re.fullmatch(rf"{PRICE}[%元]?", v) for v in cells.values()):
            return None
        if not any(re.fullmatch(rf"{NUM}元?", v) for v in cells.values()):
            return None
    name = re.sub(r"^(?:\d+[.、\s]+)?(?:品名|(?:项目|商品|物品|设备|货物|材料)?名称|项目)?\s*:?\s*", "", name)
    # Adjacent tax category labels can wrap across lines. Preserve them in
    # the original quote, and use just the actual item in the claim.
    name = re.sub(r"^(?:\*[^*]+\*)+", "", name).strip(" :|,;\n")
    name = re.sub(rf"\s+{UNIT}$", "", name)
    values = {}
    for key, value in cells.items():
        suffix = {"税率": "%?", "金额": "元?", "单价": "元?", "税额": "元?"}.get(key, "")
        digits = {"单价": PRICE, "数量": QUANTITY}.get(key, NUM)
        if re.fullmatch(rf"{digits}{suffix}", value):
            values[key] = value.rstrip("%元").replace(",", "")
    return name, values


class _Document:
    def __init__(self, kind):
        self.kind = kind
        self.lines = []
        self.taxes = []
        self.fields = {}
        self.evidence = []
        self.issues = []
        self.gross = "价税合计" if kind == "invoice" else "合计金额"
        self.identifier = "发票号码" if kind == "invoice" else "单据编号"
        self.has_gross = False

    def issue(self, code, message, page=None):
        issue = {"code": code, "message": message, "page": page}
        if issue not in self.issues:
            self.issues.append(issue)

    def record(self, field, value, row, *, money=False):
        data = _money(value) if money else value
        if field in (self.identifier, "发票代码"):
            data = re.sub(r"\s+", "", value)
            if field == "发票代码" and not re.fullmatch("[0-9]{10}(?:[0-9]{2})?", data):
                self.issue("ambiguous_number", "发票代码与票面格式不符，请核对是否为数电发票号码", row.page)
                return
            if " " in value and len(data) not in (8, 10, 12, 20):
                self.issue("ambiguous_number", f"{field}含多段数字，请核对原件", row.page)
                return
        if data is None:
            self.issue("ambiguous_amount", f"{field}金额格式异常，请核对原件", row.page)
            return
        raw_value = row.quote(value)
        if not raw_value:
            self.issue("missing_evidence", f"{field}无法定位原文，请人工核对", row.page)
            return
        self.fields.setdefault(field, {})[data] = row.page
        self.evidence.append({"field": field, "value": raw_value, "text": row.raw, **row.location()})

    def single(self, field):
        values = self.fields.get(field, {})
        if len(values) > 1:
            code = ("ambiguous_number" if field in (self.identifier, "发票代码")
                    else "ambiguous_metadata" if field in ("购买方", "销售方") else "ambiguous_amount")
            self.issue(code, f"识别到多个不同的{field}，请核对是否混入多张票据")
            return None
        return next(iter(values), None)

    def document_date(self):
        values = set()
        for field in ("开票日期", "签收日期", "验收日期"):
            for value, page in self.fields.get(field, {}).items():
                try:
                    values.add(date(*map(int, re.findall("[0-9]+", value))).isoformat())
                except ValueError:
                    self.issue("invalid_date", f"{field}不是有效日期，请核对原件", page)
                    return None
        if len(values) > 1:
            self.issue("ambiguous_metadata", "识别到多个不同的票据日期，请核对原件")
            return None
        return next(iter(values), None)

    def metadata(self, row):
        for match in NUMBER.finditer(row.text):
            label, value = match.groups()
            if label == "发票代码":
                if self.kind == "invoice":
                    self.record(label, value, row)
            elif label in ("编号", "号码") or (
                bool(re.fullmatch(INVOICE_NO, label)) == (self.kind == "invoice")
            ):
                self.record(self.identifier, value, row)
        for label, value in DATE.findall(row.text):
            field = "签收日期" if self.kind == "receipt" else "开票日期"
            if label in ("日期", field) or (self.kind == "receipt" and label == "验收日期"):
                self.record(field if label == "日期" else label, value, row)
        for label, value in PARTY.findall(row.text):
            # Vertical captions may be returned as their own "购买方信息 销售方信息" OCR row.
            if re.fullmatch(rf"{PARTY_LABEL}{PARTY_PREFIX}", value.strip()):
                continue
            if re.match(r"^(?:纳税|统一社会|税号|地址|电话|银行|账号|开户|联系人|签章|盖章|签字|编号|代码|名称$|信息$)", value.strip()):
                continue
            field = "购买方" if label in ("购买方", "购方", "购货单位") else "销售方"
            self.record(field, value.strip(), row)
        if re.search(r"作废|(?:红字|负数)(?:增值税)?(?:普通|专用)?发票|红冲|发票[)】]?\s*[(【]?(?:红字|负数)|"
                     r"价税合计(?:\(大写\))?\s*[:¥]?\s*负", row.text):
            self.issue("abnormal_invoice", "票据有作废或红字标记，请人工核对原件", row.page)
            if "作废" in row.text:
                self.issue("void_invoice", "原件含作废标记", row.page)
            else:
                self.issue("credit_invoice", "原件含红字标记，请与原蓝票核对", row.page)

    def summary(self, row, columns):
        text = row.text
        labels = list(LABEL.finditer(text))
        for i, match in enumerate(labels):
            label = match[0]
            end = labels[i + 1].start() if i + 1 < len(labels) else len(text)
            segment = text[match.end():end]
            # A credit amount is separate evidence, never a positive payable total.
            if self.kind == "invoice" and label in GROSS:
                credit = re.fullmatch(rf"[\s:（）()¥]*(?:-|负)\s*¥?\s*({NUM})\s*元?\s*", segment)
                if credit:
                    self.record("红字金额", credit.group(1), row, money=True)
                    self.issue("credit_invoice", "价税合计为负数，请按红字发票核对", row.page)
                    self.issue("ambiguous_amount", "票面含负数或外币金额，请人工核对", row.page)
                    continue
            if re.search(r"(?:[-$€£]|USD|美元|欧元|英镑)\s*¥?\s*[0-9]|[0-9]\s*(?:美元|欧元|英镑|USD)", segment, re.I):
                self.issue("ambiguous_amount", "票面含负数或外币金额，请人工核对", row.page)
                continue
            amounts = VALUE.findall(segment)
            if not amounts:
                continue
            if label == "合计" and len(amounts) == 2 and self.kind == "invoice":
                # VAT invoice footer has two columns, net and VAT, before 价税合计.
                self.record("未税金额", amounts[0], row, money=True)
                self.record("税额", amounts[1], row, money=True)
                continue
            if (label == "合计" and len(amounts) == 2 and self.kind == "receipt"
                    and columns == ["数量", "单价", "金额"] and self.lines):
                # Receipts can include a quantity footer. Validate it independently
                # before treating the second cell as the monetary total.
                counts = [item["quantity"] for item in self.lines]
                if all(counts) and sum(map(Decimal, counts)) == Decimal(amounts[0].replace(",", "")):
                    self.record(self.gross, amounts[1], row, money=True)
                    continue
            if len(amounts) != 1:
                self.issue("ambiguous_amount", "同一金额标签后有多个数字，请核对原件", row.page)
                continue
            if label == "金额" and text[:match.start()].strip(" -:") and len(labels) == 1:
                # A named row amount (e.g. 折扣金额) cannot stand in for a document total.
                continue
            if label in TAX:
                field = "税额"
            elif label in NET and not (label == "金额" and self.kind == "receipt"):
                field = "未税金额"
            elif label in ("合计", "金额合计") and self.kind == "invoice" and self.has_gross:
                field = "未税金额"
            else:
                field = self.gross
            self.record(field, amounts[0], row, money=True)

    def add_item(self, row, name, values):
        if len(self.lines) >= MAX_ROWS:
            self.issue("too_many_rows", "明细超过处理上限，请核对完整清单", row.page)
            return
        quantity, price = values.get("数量"), values.get("单价")
        amount = _money(values.get("金额", ""))
        tax = _money(values.get("税额", ""))
        rate = values.get("税率")
        cents = _rounded(Decimal(price) * 100) if price else None
        if cents is not None and cents > MAX_CENTS:
            cents = None
        if not name or not quantity or Decimal(quantity) <= 0 or cents is None or amount is None:
            self.issue("incomplete_row", "明细名称、数量、单价或金额缺失或异常，请人工核对", row.page)
        matches = quantity and price and amount is not None and _line_cents(quantity, price) == amount
        if price and _money(price) is None and (self.kind != "invoice" or not matches or cents is None):
            self.issue("price_precision", "单价超过分位精度或金额范围，行金额按原文核算，请核对单价", row.page)
        if quantity and price and amount is not None and not matches:
            self.issue("line_amount_mismatch", "明细数量乘单价与行金额不符", row.page)
        if rate and amount is not None and tax is not None:
            if _rounded(Decimal(rate) * amount / 100) != tax:
                self.issue("line_tax_mismatch", "明细税率与行税额不符", row.page)
        self.lines.append({"name": name, "quantity": quantity, "unitPriceCents": cents,
                           "unitPrice": price if cents is not None else None, "amountCents": amount,
                           "taxCents": tax, "taxRate": rate, "evidence": row.raw, **row.location()})
        self.taxes.append(tax)

    def read(self, rows):
        self.has_gross = any("价税合计" in row.text or "小写" in row.text for row in rows)
        columns = []
        for row in rows:
            if row.score < MIN_SCORE:
                self.issue("low_confidence", "OCR 置信度偏低，请对照原件复核", row.page)
            self.metadata(row)
            text = row.text
            if columns:
                text = re.sub(rf"\s+({UNIT})(?=[0-9])", r" \1 ", text)
            if "单价" in text and ("金额" in text or "小计" in text) and not re.search(r"[0-9]", text):
                columns = ["金额" if label.startswith("小计") else label[:2] for label in ITEM_LABEL.findall(text)]
                continue
            restored = _restore_rate(text, columns)
            item = _item(restored, columns) if restored else None
            if item:
                if restored != text:
                    self.issue("ocr_joined_columns", "明细列间距异常，已按表头和金额复算后分列，请核对原件", row.page)
                self.add_item(row, *item)
            else:
                self.summary(row, columns)
                if LABEL.search(text):
                    columns = []
                elif columns and re.search(r"[0-9]\.[0-9]", text):
                    self.issue("incomplete_row", "表格中有无法分列的金额，请核对原件", row.page)

    def result(self):
        number, code = self.single(self.identifier), self.single("发票代码")
        total = self.single(self.gross)
        net, tax = self.single("未税金额"), self.single("税额")
        if len(self.fields.get(self.identifier, {})) > 1 or len(self.fields.get("发票代码", {})) > 1:
            total = None
        if self.kind != "unknown":
            if not number and self.kind == "invoice":
                self.issue("missing_number", "未识别到发票号码，请核对原件")
            if total is None:
                self.issue("missing_total", "未可靠识别票据总金额，请核对原件")
            if not self.lines:
                self.issue("missing_rows", "未识别到商品明细，请核对数量和单价")
        expected = total
        if self.kind == "invoice":
            expected = net
            if net is None or tax is None:
                self.issue("missing_tax", "发票未税金额或税额缺失，不能按零税额处理")
            elif total is not None and net + tax != total:
                self.issue("tax_sum_mismatch", "未税金额与税额之和不等于价税合计")
            if tax is not None and self.taxes and None not in self.taxes and sum(self.taxes) != tax:
                self.issue("lines_tax_mismatch", "明细税额之和与合计税额不符")
        amounts = [item["amountCents"] for item in self.lines]
        if expected is not None and amounts and None not in amounts and sum(amounts) != expected:
            self.issue("lines_total_mismatch", "明细金额之和与票据金额不符")
        return {"kind": self.kind, "number": number, "invoiceCode": code, "totalCents": total,
                "netCents": net, "taxCents": tax, "date": self.document_date(),
                "buyer": self.single("购买方"), "seller": self.single("销售方"),
                "lines": self.lines, "evidence": self.evidence, "issues": self.issues}


def extract(pages: list[dict], declared: str) -> dict:
    rows = [row for page in pages for row in _rows(page)]
    if not rows and declared in ("invoice", "receipt"):
        # Only an explicit selection can open a blank, unverified manual form.
        # Never infer a kind for generic uploads or replace conflicting OCR.
        doc = _Document(declared)
        doc.issue("no_text", "原件未识别到文字，类型由上传人指定，请对照原件补录并由财务复核。")
        return doc.result()
    text = "\n".join(row.text for row in rows)
    receipt = bool(RECEIPT.search(text)) or ("签收人" in text and "数量" in text)
    receipt_pages = {row.page for row in rows if RECEIPT.search(row.text)}
    invoice = any(
        INVOICE.search(row.text) or "价税合计" in row.text
        or (row.page not in receipt_pages and re.search(r"发票号|发票代码", row.text))
        for row in rows
    )
    if invoice == receipt:
        doc = _Document("unknown")
        if invoice:
            doc.issue("mixed_documents", "同一材料含发票与签收单，请分开上传并核对金额")
        else:
            doc.issue("unknown_kind", "未可靠识别材料类型，请核对原件")
    else:
        doc = _Document("invoice" if invoice else "receipt")
        if declared in ("invoice", "receipt") and declared != doc.kind:
            doc.issue("kind_mismatch", "上传类别与票面识别类型不一致，请核对材料")
        if invoice and (conflict := invoice_conflict(rows)):
            doc.issue(*conflict)
            # Retain the original identifiers and their positions for verification.
            # Never merge line items, totals or parties across invoices.
            for row in rows:
                doc.metadata(row)
            result = doc.result()
            result.update(number=None, invoiceCode=None, buyer=None, seller=None, date=None)
            return result
        doc.read(rows)
    return doc.result()
