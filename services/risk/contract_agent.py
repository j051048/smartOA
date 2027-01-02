"""校园合同只读初筛。仅提取显式约定，提醒人工复核，不判断合同效力。"""

import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal
from functools import partial

from .contract_runtime import Passage, assess, choices, select_evidence

# 试点提示参数，不代表法定或校方规定。
SHORT_PAYMENT_DAYS = 7
MIN_WARRANTY_MONTHS = 12
MIN_CONFIDENCE = 0.85


@dataclass(frozen=True)
class Check:
    title: str
    suggestion: str
    topic: str


CHECKS = {
    "imbalance": Check("权责不对等", "逐项对照双方解除、变更、索赔权和违约责任，补充对等约束。",
                       r"单方|单独|任意|随时|自行|全部|一切|所有|解释权|权利|义务|违约责任|对等|同等|独自|无限|无条件"),
    "exemption": Check("免责与责任限制", "核对免责范围、赔偿上限和例外，明确交付瑕疵及延误的责任。",
                       r"免责|免除|免于|不负|概不|无须|无需|不承担|不予|不负责|不赔|责任|赔偿|担责|与.{1,4}无关"),
    "payment": Check("付款期限与滞纳金", "核实付款起算条件和校内审批周期，协商宽限期、费率及上限。",
                     r"付款|支付|付清|结清|付讫|付至|预付|缴纳|滞纳金|逾期|罚息|货款|违约金"),
    "acceptance": Check("付款与验收衔接", "明确验收标准、签字人和整改期限，将付款节点与合格验收挂钩。",
                        r"验收|付款|支付|付清|预付|付讫|付至|结清|货款|款项"),
    "warranty": Check("质保期限", "对照采购文件与产品要求核实质保起算日、期限、范围和维修响应。",
                      r"质保|保修|质量保证|免费维修|保质期"),
    "jurisdiction": Check("争议管辖", "核实争议地点和处理机构，评估异地维权成本，协商适当地点。",
                          r"管辖|仲裁|法院|诉讼|起诉|争议|纠纷"),
}

PARTY = re.compile(
    r"([甲乙])方(?:单位)?(?:\([^()]{1,16}\))?(?:名称)?(?:[:为系]|是)"
    r"([^,;。:、]{2,100}?)(?=$|[,;。:]|(?:采购人|供应商)?(?:\()?[甲乙]方|地址|法定代表|联系人|统一社会信用|合同[总金]"
    r"|(?:合同)?(?:签订|签署|签约)?(?:日期|时间)(?=[:为是0-9]))"
)
UNLABELLED = re.compile(r"^([甲乙])方(?:\([^()]{1,16}\))?([一-鿿A-Za-z0-9]{2,80}"
                        r"(?:学校|小学|中学|大学|学院|幼儿园|公司|商行))$")
SCHOOL = re.compile(r"学校|小学|中学|大学|学院|幼儿园|校方|中专|职高|教育中心|[一二三四五六七八九十]中")
AMOUNT = re.compile(
    r"(?:合同(?:含税)?(?:总金额|总价款?|金额|总额|价款|款总额)|总价款?|价税合计|总金额|金额合计|总计)"
    r"(?:[^0-9,]{0,36}小写\)?)?"
    r"(?:\((?:含税|小写|人民币|元)\)|[:为是]|人民币|RMB|CNY|¥){0,6}"
    r"([0-9]{1,3}(?:,[0-9]{3}){1,3}|[0-9]{1,10})(\.[0-9]{1,2})?(万?元|万)?"
    r"(?![0-9.%]|,[0-9]|万|亿|美元|欧元|港元)"
)
HEADER = re.compile(r"(?:第[一二三四五六七八九十\d]+条|[一二三四五六七八九十\d]+[、.]|"
                    r"[甲乙]方(?:名称)?[:(]|(?:采购人|供应商)\([甲乙]方\)|合同(?:总|金额)|"
                    r"(?:质保|保修)期|争议解决|付款方式)")
END = re.compile(r"(?:学校|公司|小学|中学|大学|学院|幼儿园|医院|责任|赔偿|损失|合同|协议|"
                 r"元|个月|年|付款|款项|货款|价款|全款|验收|管辖|解决|滞纳金|违约金|为准)$")


def _compact(text):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text))


# A two-column table often has no colon between the label and the name.
# Require a complete, explicit role pair and a single organization on that row.
_TABLE_PARTY = re.compile(
    r"([甲乙])方/(需方|供方|采购方|供应商|买方|卖方|供货方|采购人):?"
    r"([\u3400-\u9fffA-Za-z0-9()·&-]{2,80}(?:公司|学校|大学|学院|中学|小学|幼儿园|商行|合作社|经营部))"
)


def table_party(text):
    match = _TABLE_PARTY.fullmatch(_compact(text))
    if match and not re.search(r"^(?:应|须|负责|不得|有权|支付|指定)|[甲乙]方|或|待确认|待定|见附件", match[3]):
        return match.groups()
    return None


@dataclass(frozen=True)
class Rule:
    enabled: bool = True
    level: str = "medium"
    keywords: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class Policy:
    payment_days: int
    warranty_months: int
    checks: dict[str, Rule]

    @classmethod
    def parse(cls, data):
        """Validate the entire revision snapshot. Never fall back on partial input."""
        if not isinstance(data, dict) or data.keys() != {"paymentDays", "warrantyMonths", "checks"}:
            raise ValueError("invalid policy")
        days, months, checks = data["paymentDays"], data["warrantyMonths"], data["checks"]
        if (type(days) is not int or not 1 <= days <= 90 or type(months) is not int or not 1 <= months <= 120
                or not isinstance(checks, list) or len(checks) != len(CHECKS)):
            raise ValueError("invalid thresholds or checks")
        rules = {}
        for item in checks:
            if not isinstance(item, dict) or item.keys() != {"code", "enabled", "level", "keywords"}:
                raise ValueError("invalid rule")
            code, words = item["code"], item["keywords"]
            if (not isinstance(code, str) or code not in CHECKS or code in rules or type(item["enabled"]) is not bool
                    or item["level"] not in ("high", "medium") or not isinstance(words, list) or len(words) > 20):
                raise ValueError("invalid rule")
            terms = {}
            for word in words:
                if (not isinstance(word, str) or not 2 <= len(word) <= 32 or word != word.strip()
                        or any(unicodedata.category(c) in ("Cc", "Cs") for c in word)):
                    raise ValueError("invalid keyword")
                key = _compact(word)
                if not key or key in terms:
                    raise ValueError("empty or duplicate keyword")
                terms[key] = word
            rules[code] = Rule(item["enabled"], item["level"], tuple(terms.items()))
        return cls(days, months, rules)


DEFAULT_POLICY = Policy(SHORT_PAYMENT_DAYS, MIN_WARRANTY_MONTHS, {code: Rule() for code in CHECKS})


def _keyword_matches(lines, keywords):
    """Literal matches may wrap. Keep only the necessary suffix and its source IDs."""
    if not keywords:
        return [], set()
    tail = max(len(key) for key, _ in keywords)
    prefix, owners, matched, refs = "", [], set(), set()
    for ref, line in lines.items():
        if owners and ref[0] - owners[-1][0] > 1:
            prefix, owners = "", []
        text = _compact(line["text"])
        combined = prefix + text
        for key, word in keywords:
            # The first occurrence ending on this line also covers any earlier
            # lines used by later occurrences of the same word ending here.
            start = combined.find(key, max(0, len(prefix) - len(key) + 1))
            if start >= 0:
                matched.add(word)
                refs.add(ref)
                refs.update(owners[start:])
        prefix = combined[-tail:]
        owners = (owners + [ref] * min(tail, len(text)))[-tail:]
    return [word for _, word in keywords if word in matched], refs


def _sources(pages, notices):
    lines = {}
    gaps, weak = [], set()
    for page in pages:
        n = page["page"]
        start = len(lines)
        for index, line in enumerate(page["lines"], 1):
            if not line["text"].strip():
                continue
            lines[n, index] = dict(page=n, line=index, text=line["text"],
                                   box=list(line["box"]), confidence=line["confidence"])
            if line["confidence"] < MIN_CONFIDENCE:
                weak.add(n)
        if len(lines) == start:
            gaps.append(n)
    if not lines:
        notices.append("未提取到有效文字，请对照原件人工复核全部条款。")
    if gaps:
        notices.append(f"第{'、'.join(map(str, gaps))}页未提取到文字，跨页内容可能缺失，请人工核对。")
    if weak:
        notices.append(f"第{'、'.join(map(str, sorted(weak)))}页存在低置信度文字，请人工核对原件。")
    return lines


def _clauses(lines):
    """Join wrapped lines, including page boundaries. Never bridge an absent page."""
    clause, refs = "", []
    for ref, line in lines.items():
        text = _compact(line["text"])
        if re.fullmatch(r"(?:第?\d+页(?:共\d+页)?|[-–]\d+[-–]|\d+/\d+)", text):
            continue
        if clause and (ref[0] - refs[-1][0] > 1 or HEADER.match(text)
                       or AMOUNT.search(clause) or (PARTY.search(clause) and re.match(r"[甲乙]方", text))
                       or (END.search(clause) and not re.match(
                           r"[,的后前内时起]|合格|通过|人民法院|不承担|不少于|承担|签订|签署|生效", text))):
            yield clause, refs
            clause, refs = "", []
        for part in re.split(r"([;。！？!?])", text):
            if not part:
                continue
            if part in ";。！？!?":
                if clause:
                    yield clause, refs
                    clause, refs = "", []
                continue
            clause += part
            if not refs or refs[-1] != ref:
                refs.append(ref)
            if len(clause) >= 512:
                yield clause, refs
                clause, refs = "", []
    if clause:
        yield clause, refs


def _procurement_notice(pages):
    """Preserve original trading roles without assigning contractual sides or risk direction."""
    from .joint_fields import extract
    from .recognize import RecognitionError

    try:
        fields = extract(pages)
    except RecognitionError:
        # Missing source coordinates preclude this hint, not the independent contract checks.
        return None
    buyer, seller = fields["buyer"], fields["seller"]
    if fields["kind"] != "contract" or not buyer or not seller or buyer.casefold() == seller.casefold():
        return None
    # Joint review also accepts receiving, invoice and application units. These
    # alone are insufficient to describe the parties to a purchase contract.
    labels = {"buyer": "采购人|采购单位|采购方|购买方|买方|购方|购货单位|需方|购货方",
              "seller": "销售方|销方|卖方|供应商|供货单位|供货方|供方|供货商|供应单位|供应方"}
    sources = {item["field"]: _compact(item["text"]) for item in fields["evidence"]
               if item["confidence"] >= MIN_CONFIDENCE}
    if "kind" not in sources:
        return None
    for field, roles in labels.items():
        name = fields[field]
        if re.search(r"或|见(?:附件|附录|清单)|^(?:未知|待|未)(?:核实|核对|明确|确认|确定|填写|指定|签订|补充|$)", name):
            return None
        if not re.search(rf"(?:{roles})(?:单位)?(?:信息)?:?(?:名称)?[:为系是=]{re.escape(name)}",
                         sources.get(field, "")):
            return None
    return f"合同列明采购方为{buyer}，供应方为{seller}。原文未标明甲乙方，请人工核对校方角色及风险方向。"


def _identity(clauses, notices, pages):
    parties = {"甲": set(), "乙": set()}
    amounts = set()
    for page in pages:
        for line in page["lines"]:
            if row := table_party(line["text"]):
                side, _, name = row
                parties[side].add(name)
    for text, _ in clauses:
        labeled = re.sub(r"\(([甲乙])方\)(?=:)", r"\1方", text)
        for side, name in PARTY.findall(labeled) or UNLABELLED.findall(labeled):
            if re.search(r"[一-鿿A-Za-z]", name) and not re.search(r"^(?:应|须|负责|不得|有权|支付)", name):
                parties[side].add(name)
        for match in AMOUNT.finditer(text):
            cents = Decimal(match[1].replace(",", "") + (match[2] or "")) * 100
            if match[3] in {"万元", "万"}:
                cents *= 10000
            if 0 < cents <= 999_999_999_999:
                amounts.add(int(cents))
    trading_roles = None
    if not any(parties.values()) and not any(re.search("[甲乙]方", text) for text, _ in clauses):
        trading_roles = _procurement_notice(pages)
    names = {}
    for side, options in parties.items():
        names[side] = next(iter(options)) if len(options) == 1 else None
        if not names[side] and not trading_roles:
            problem = "识别到多个名称" if options else "未识别到名称"
            notices.append(f"{side}方{problem}，请人工核对合同主体。")
    schools = [side for side, name in names.items() if name and SCHOOL.search(name)
               and not re.search(r"公司|企业|商行|经营部|事务所", name)]
    school = schools[0] if len(schools) == 1 and all(len(opts) <= 1 for opts in parties.values()) else None
    if trading_roles:
        notices.append(trading_roles)
    elif not school:
        notices.append("无法唯一确定学校是甲方还是乙方，请人工核对校方角色及风险方向。")
    elif school == "乙":
        notices.append("按名称推测学校为乙方，已从乙方视角检查，请人工确认采购和付款角色。")
    if len(amounts) != 1:
        notices.append(("合同总额存在多个数值" if amounts else "未识别到明确合同总额") + "，请人工核对金额。")
    return names, school, next(iter(amounts)) if len(amounts) == 1 else None


NUMBER = r"(?:\d{1,4}(?:\.\d{1,2})?|[零一二三四五六七八九十两]{1,3}|半)"
PAY = r"(?:付款|支付|付清|结清|付讫|付至|付全款|预付|缴纳|给付)"
DAY = re.compile(rf"(?<![月0-9])({NUMBER})个?(?:工作|自然)?[日天](?:内|(?=,|$))")
WARRANTY = re.compile(
    rf"(?:质量保证|保质|保修|质保|免费维修)(?:服务)?(?:期限?|时间|时长)?"
    rf"[^,]{{0,24}}?({NUMBER})个?(月|年|天|日)"
)


def _number(value):
    if value == "半":
        return 0.5
    if value[0].isdigit():
        return float(value)
    digits = "零一二三四五六七八九"
    value = value.replace("两", "二")
    if value in digits and len(value) == 1:
        return digits.index(value)
    if re.fullmatch("[一二三四五六七八九]?十[一二三四五六七八九]?", value):
        tens, units = value.split("十")
        return digits.index(tens or "一") * 10 + digits.index(units or "零")
    return None


def _imbalance(text, us, other):
    power = r"(?:单方(?:面)?|任意|随时|自行|无条件)(?:享有|有权)?(?:决定|变更|调整|解释|修改|解除|终止|取消|解约|涨价)"
    if re.search(r"均有权|双方均|任何一方", text):
        return "low", "读到对双方权利的约束，请核实例外及其他条款。"
    grant = re.search(rf"{other}[^,]{{0,16}}(?:{power}|最终解释权)|最终解释权[^,]{{0,8}}{other}", text)
    denied = r"不得|无权|不可|不能|禁止|不享有|不允许|不具有|不属于|不归|不由|不再享有|不应|不单方"
    if grant and not re.search(denied, text[max(0, grant.start() - 4):grant.end()]):
        return "high", f"条款可能赋予{other}单方决定或最终解释的权利，校方履约条件可能受影响。"
    if re.search(denied, text) and re.search(r"单方|解释权|随时|任意", text):
        return "low", "读到对单方权利的约束，请核实例外及其他条款。"
    burden = r"(?:全部|所有|一切|无限|单独)[^,]{0,8}(?:责任|损失|风险|赔偿|义务|后果)"
    if re.search(rf"{us}[^,]{{0,12}}(?:承担|负担|负责|承受){burden}|{burden}[^,]{{0,8}}由{us}[^,]{{0,5}}承担|"
                 rf"由{us}(?:一方|单独|全部|独自)承担|{us}[^,]{{0,5}}(?:单独|独自)承担", text) and not re.search(
                     r"不承担|无需承担|免于承担|不负担|无须承担", text):
        return "high", f"条款可能将责任或损失集中给校方（{us}），请核实是否区分过错和责任范围。"
    if re.search("双方|对等|同等|各自", text):
        return "low", "可见双方权责表述，仍需对照各项具体约束。"


def _exemption(text, us, other):
    exempt = r"(?:不承担|不负|不负责|不赔|不予赔偿|概不|免于|免除|免责|无[须需](?:承担|负责|赔偿)|不担责)"
    if re.search(r"不免|未免|(?:不得|不能|禁止|不可|并非|并不|不予|无权|不应|不允许|并未|不再).{0,6}" + exempt, text):
        return "low", "可见对免责的否定或限制，请核对完整条件。"
    if re.search(rf"{other}(?:对{us})?(?:(?!{us}).){{0,35}}?{exempt}|免除[^,]{{0,5}}{other}[^,]{{0,6}}责任|与{other}无关", text):
        if re.search("不可抗力|因甲方原因|因乙方原因|过错|除外|除非|双方|任何一方", text):
            return "manual", f"涉及{other}的附条件免责，请人工区分适用范围。"
        return "high", f"疑似约定{other}可免责，可能影响学校追偿或要求补救。"
    if re.search(rf"{other}[^,]{{0,12}}(?:仅承担|责任上限|赔偿上限|赔偿[^,]{{0,8}}(?:限于|不超过))", text):
        return "medium", f"疑似限制{other}的赔偿范围或上限，需核对损失覆盖情况。"
    if re.search(rf"(?:{other}|双方)[^,]{{0,18}}(?:承担|负责|赔偿)", text):
        return "low", "可见责任承担约定，请核实有无其他免责例外。"


def _payment(text, us, other, *, days):
    if not re.search(PAY + "|逾期|滞纳金|罚息", text):
        return
    if _other_pays(text, us, other):
        return "manual", f"可能由{other}付款，请从校方收款角度核实账期与逾期责任。"
    late = re.search(r"滞纳金|罚息|逾期(?:付款)?利息|(?:迟延|延期|逾期).{0,28}(?:违约金|按日|每日|每天)|付款违约金", text)
    waived = re.search(r"(?:不|无|免|不得|无需|取消|禁止|未约定|不予).{0,6}(?:滞纳金|违约金|罚息|利息)|"
                       r"(?:滞纳金|违约金|罚息|利息)(?:为|按|:)?0(?:\.0+)?(?:元|%|$)", text)
    deadline = DAY.search(text)
    short = (deadline and _number(deadline[1]) is not None
             and 0 < _number(deadline[1]) <= days
             and re.search(PAY, text) and not re.search(r"不少于|不得少于|无需|无须|不得付款|不支付", text))
    if late and not waived:
        suffix = f"且付款期限可能不超过{days}天" if short else ""
        return "high" if short else "medium", f"可见逾期费用约定{suffix}，请核实付款方、费率和累计上限。"
    if short or re.search(rf"(?:当天|当日|立即|即刻){PAY}", text):
        return "medium", f"付款时间可能处于试点关注范围（{days}天内），请核对审批所需时间。"
    if deadline or waived:
        return "low", "已定位期限或逾期费用条款，请逐项核对付款起算点和费用条件。"


def _other_pays(text, us, other):
    return re.search(rf"{other}(?:应当?|需|须|负责|在|于|向{us}|逾期|未按时|迟延|作为付款方|未付款)"
                     rf"(?:(?!{us}).){{0,22}}?{PAY}", text) or re.search(rf"{other}{PAY}|{us}收到{other}.*款", text)


def _acceptance(text, us, other):
    if not re.search(PAY, text):
        return
    if _other_pays(text, us, other):
        return "manual", f"疑似由{other}付款，请人工核实交付和收款节点。"
    # A final instalment tied to acceptance does not protect the initial advance.
    first = re.split(r",验收(?:通过|合格|完成)?后", text, maxsplit=1)[0]
    if re.search(PAY, first):
        text = first
    if re.search(r"(?:无[需须]|不必|不需要)以验收|不以验收|与验收无关|不受验收", text):
        if re.search(r"(?:不得|不能|不可).{0,5}(?:不以验收|与验收无关|不受验收)", text):
            return "manual", "涉及付款与验收的多重限定，请人工核对实际付款条件。"
        return "medium", "付款可能不以验收为条件，请核实付款比例和验收约束。"
    if re.search(rf"(?:不得|不可|禁止|不予|不允许|无需|不能|无须|不再|不).{{0,5}}{PAY}|"
                 r"验收(?:合格|通过|完成|无误|确认)?(?:之|以)?后|以验收.{0,8}(?:前提|条件)", text) and not re.search(
                     r"无需验收|无须验收|不经(?:过)?验收", text):
        return "low", "读到验收后付款或对提前付款的限制，仍需核对分期和例外。"
    early = re.search(rf"验收(?:合格|通过|完成)?(?:之|以)?前|未(?:经|通过|完成|进行)?验收|"
                      rf"无需验收|无须验收|不以验收|与验收无关|不受验收|不经(?:过)?验收|"
                      rf"{PAY}.{{0,14}}(?:后|再).{{0,8}}验收|预付|先款后货|"
                      rf"(?:签订|签署|签约|生效|订立|盖章).{{0,22}}{PAY}", text)
    if early:
        full = re.search("全款|全部|全额|100%|百分之百|一次性|付清", text)
        return ("high" if full else "medium",
                "疑似验收前付清或全额预付，校方可能缺少整改保障。" if full else
                "付款可能早于验收或单独以签约为条件，请核实付款比例和验收约束。")


def _warranty(text, us, other, *, minimum):
    if re.search(r"无(?:任何)?(?:质保|保修)|不(?:提供|负责)(?:免费)?(?:质保|保修)|不予保修", text):
        return "high", "疑似未提供质保服务，请人工核实免费维修及更换安排。"
    match = WARRANTY.search(text)
    if not match or _number(match[1]) is None:
        return "manual", "涉及质保，但无法确认完整期限，请对照原文与采购附件。"
    amount = _number(match[1])
    months = amount * 12 if match[2] == "年" else amount
    limit = 365 * minimum / 12 if match[2] in "日天" else minimum
    below = re.search(r"(?<!不)(?<!不得)(?<!不能)(?:少于|低于)|不足", text)
    if months < limit or months == limit and below:
        return "medium", f"识别到质保期限可能短于提示值{minimum}个月，请对照采购约定。"
    if not re.search("不超过|至多|以内", text):
        return "low", "已定位质保期限，请核对是否覆盖全部设备、易损件和售后服务。"
    return "manual", "仅识别到质保期限上限，请核对实际保障时长。"


def _jurisdiction(text, us, other):
    if not re.search("法院|诉讼|仲裁|管辖|起诉", text):
        return
    venue = rf"{other}(?:的)?(?:所在地|住所地|注册地|住所|经营地|属地|所在地的|指定)"
    if re.search(rf"(?:不得|不能|不可|不在|不由|不向|不选择|禁止|排除|并非).{{0,10}}{venue}|"
                 rf"{venue}.{{0,10}}(?:无管辖权|不得管辖|不予管辖)", text):
        return "low", "可见管辖地点的排除或限制，请核实实际约定。"
    if re.search(venue, text):
        if re.search(rf"{us}(?:所在地|住所地|注册地)|任一方|双方任选", text):
            return "manual", "出现多个可选地点，请人工核对管辖约定。"
        return "medium", f"争议处理地点可能偏向{other}，请评估校方异地维权成本。"
    if re.search(rf"{us}(?:所在地|住所地|注册地)|被告住所地|合同履行地", text):
        return "low", "已定位争议处理地点，仍需核实实际履行地点和约定机构。"


READERS = dict(imbalance=_imbalance, exemption=_exemption, payment=_payment,
               acceptance=_acceptance, warranty=_warranty, jurisdiction=_jurisdiction)
RANK = {"high": 3, "medium": 2, "manual": 1, "low": 0}


def _read(code, passages, school, reader, rule, lines):
    if not rule.enabled:
        return dict(code=code, level="manual", reason="本版规则已停用此项自动检查，请人工核对原件。", refs=[])
    hits = []
    for passage in passages:
        if code not in passage.purposes:
            continue
        if not school and code != "warranty":
            result = ("manual", "学校角色不明，请先核对主体，再判断本条对学校的影响。")
        else:
            result = reader(passage.excerpt, f"{school}方", "乙方" if school == "甲" else "甲方")
        if result:
            hits.append((*result, passage))
    words, keyword_refs = _keyword_matches(lines, rule.keywords)
    if not hits and not words:
        return dict(code=code, level="manual", reason="未定位到足够明确的条款，请人工核对原件及附件。", refs=[])
    level, reason, _ = max(hits, key=lambda item: RANK[item[0]], default=("manual", "", None))
    if words:
        if level == "low":
            reason = ""
        level = max(level, rule.level, key=RANK.get)
        reason += "命中校方补充关键词「" + "」「".join(words) + "」，请结合上下文核对。"
    refs = [ref for risk, _, row in hits if risk == level or risk in {"medium", "high"} for ref in row.refs]
    refs.extend(keyword_refs)
    return dict(code=code, level=level, reason=reason, refs=refs)


def analyze(pages: list[dict], policy: Policy = DEFAULT_POLICY) -> dict:
    notices = ["本地规则初筛，仅供人工复核。低关注不代表无风险，结果不构成法律意见。"]
    lines = _sources(pages, notices)
    clauses = list(_clauses(lines))
    names, school, amount = _identity(clauses, notices, pages)
    records = [
        Passage(text, refs, topics, min(lines[ref]["confidence"] for ref in refs))
        for text, refs in clauses
        if (topics := [code for code, check in CHECKS.items() if re.search(check.topic, text)])
    ]
    passages = select_evidence(records, CHECKS)
    readers = dict(READERS, payment=partial(_payment, days=policy.payment_days),
                   warranty=partial(_warranty, minimum=policy.warranty_months))
    plan = choices(passages, readers)
    findings = assess([_read(code, passages, school, readers[code], policy.checks[code], lines)
                       for code in plan], CHECKS, lines, notices)
    return dict(partyA=names["甲"], partyB=names["乙"], schoolRole={"甲": "A", "乙": "B"}.get(school, "unknown"),
                amountCents=amount, notices=notices, findings=findings)
