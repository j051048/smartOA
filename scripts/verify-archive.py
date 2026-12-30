"""Offline, read-only verification of a campus claim evidence ZIP (format 1)."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import stat
import sys
import zipfile
import zlib

SUMS = "SHA256SUMS.txt"
FIXED = {SUMS, "index.html", "manifest.json", "reviews.json", "appendix.json"}
FILES = re.compile(r"(?:(?:originals|receipts|linked)/[1-9][0-9]*\.(?:pdf|png|jpg)|pages/[1-9][0-9]*-[1-9][0-9]*\.jpg)")
HEX = re.compile(r"[0-9a-fA-F]{64}")
TYPES = {"application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg"}
HEADERS = {"pdf": b"%PDF-", "png": b"\x89PNG\r\n\x1a\n", "jpg": b"\xff\xd8\xff"}
MIB = 1024 * 1024


class Invalid(ValueError):
    """A controlled message with no invoice, reviewer or file contents."""


def require(condition, message):
    if not condition:
        raise Invalid(message)


def number(value, minimum=1):
    require(type(value) is int and minimum <= value < 2**64, "编号或长度无效")
    return value


def digest(value):
    require(isinstance(value, str) and HEX.fullmatch(value), "SHA-256 指纹格式不正确")
    return value.lower()


def document(raw):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), "JSON 存在重名字段")
        return obj

    obj = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    require(isinstance(obj, dict), "档案 JSON 结构错误")
    return obj


def inventory(archive):
    members = archive.infolist()
    require(len(members) <= 4096 and sum(f.file_size for f in members) <= 1024 * MIB, "档案超过离线核验容量")
    names = set()
    for info in members:
        name = info.filename
        require(info.orig_filename == name and (name in FIXED or FILES.fullmatch(name)), "ZIP 路径不合法或含有清单外文件")
        require(name not in names, "ZIP 存在重复路径")
        require(stat.S_IFMT(info.external_attr >> 16) in (0, stat.S_IFREG) and not info.flag_bits & 1
                and info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED), "ZIP 条目类型不支持")
        require(info.file_size > 0, "ZIP 含空文件")
        if name in {SUMS, "manifest.json", "appendix.json"}:
            require(info.file_size <= 8 * MIB, "档案清单超过离线核验容量")
        names.add(name)
    require(FIXED <= names, "缺少必要的档案文件")
    checks = {}
    for line in archive.read(SUMS).decode("ascii").splitlines():
        match = re.fullmatch(r"([0-9A-Fa-f]{64})  ([!-~]+)", line)
        require(match and match[2] not in checks, "SHA256SUMS.txt 格式错误或路径重复")
        checks[match[2]] = match[1].lower()
    require(set(checks) == names - {SUMS}, "校验清单与 ZIP 文件集合不一致")
    return checks


def evidence_parts(manifest, archive, checks):
    claim = manifest["claim"]
    require(number(manifest["format"]) == 1 and number(manifest["revisionId"]) == number(claim["id"])
            and claim["state"] == "archived" and isinstance(manifest["archiveNo"], str)
            and manifest["archiveNo"] and manifest["archiveNo"] == claim["archiveNo"], "归档版本或单据标识不一致")
    attachments = {number(a["id"]): a for a in claim["attachments"]}
    require(attachments and len(attachments) == len(claim["attachments"]), "原件清单为空或编号重复")
    expected = set()
    originals = set()
    chunks = []
    for no, part in enumerate(manifest["parts"], start=1):
        require(number(part["no"]) == no, "档案分片序号不连续")
        key, page = number(part["attachmentId"], 0), number(part["page"], 0)
        size, sha = number(part["size"]), digest(part["sha256"])
        if part["kind"] == "reviews":
            require(key == page == 0 and part["name"] == "reviews.json" and part["mediaType"] == "application/json",
                    "审核分片标识错误")
            chunks.append((size, sha))
            continue
        require(not chunks and key in attachments, "原件编号不存在或审核分片不连续")
        if part["kind"] == "original":
            ext = TYPES.get(part["mediaType"])
            require(ext and page == 0 and key not in originals and attachments[key]["name"] == part["name"]
                    and number(attachments[key]["size"]) == size, "原件与报账附件不一致")
            name = f"originals/{key}.{ext}"
            originals.add(key)
        else:
            require(part["kind"] == "page" and key in originals and 1 <= page <= 30
                    and part["mediaType"] == "image/jpeg", "预览页缺少原件或页码无效")
            name = f"pages/{key}-{page}.jpg"
        require(name not in expected and checks.get(name) == sha and archive.getinfo(name).file_size == size,
                "原件或预览页与归档清单不符")
        expected.add(name)
    require(originals == set(attachments) and chunks, "缺少原件或审核分片")
    require(sum(size for size, _ in chunks) == archive.getinfo("reviews.json").file_size, "审核分片总长度不符")
    return expected, chunks


def receipts(appendix, checks):
    expected, seen = set(), set()
    require(isinstance(appendix["payments"], list), "付款附录无效")
    for payment in appendix["payments"]:
        key = number(payment["itemId"])
        require(key not in seen and type(payment["hasReceipt"]) is bool, "付款编号重复或回单标识无效")
        seen.add(key)
        if "events" in payment:
            require(all(number(e["itemId"]) == key for e in payment["events"]), "付款事件与本单不符")
            vouchers = payment["vouchers"]
            require(all(number(v["itemId"]) == key and number(v["amountCents"]) == number(payment["amountCents"])
                        and v["direction"] in (1, -1) for v in vouchers), "付款凭证金额或归属异常")
            if payment["state"] == "reversed":
                require(payment["reverseRef"] and payment["reverseOn"] and payment["reverseReason"], "缺少冲正凭据")
                if vouchers:
                    pair = {v["direction"]: v for v in vouchers}
                    require(len(vouchers) == 2 and set(pair) == {1, -1}
                            and pair[1]["voucherNo"] == pair[-1]["originalNo"], "冲正凭证未对应原凭证")
            else:
                require(all(v["direction"] == 1 for v in vouchers), "未冲正付款存在红字凭证")
        sha = payment["receiptSha256"]
        if not payment["hasReceipt"]:
            require(sha in (None, ""), "付款记录标记无回单但保留回单指纹")
            continue
        matches = {f"receipts/{key}.{ext}" for ext in HEADERS} & checks.keys()
        require(len(matches) == 1 and checks[next(iter(matches))] == digest(sha), "回单缺失、重复或与付款附录不一致")
        expected.update(matches)
    return expected


def settlements(links, manifest, checks):
    expected = set()

    def linked(file, visible):
        require((file is not None) == visible, "关联凭据与授权范围不符")
        if visible:
            ext = TYPES.get(file["mediaType"])
            name = f'linked/{number(file["id"])}.{ext}'
            require(ext and name not in expected and checks.get(name) == digest(file["sha256"]), "关联凭据缺失、重复或指纹不符")
            expected.add(name)

    trip, purchase = links.get("travel"), links.get("purchase")
    if trip is None and purchase is None:
        return expected
    cost = number(manifest["claim"]["amountCents"])
    if trip is not None:
        require(purchase is None and not links["payments"] and type(trip["proof"]) is bool, "差旅结算来源不一致")
        loan = number(trip["advanceCents"], 0)
        amounts = {"advance": loan, "offset": min(cost, loan), "refund": max(loan-cost, 0), "supplement": max(cost-loan, 0)}
        require(all(number(trip[k+"Cents"], 0) == v for k, v in amounts.items()), "差旅抵扣或差额不符")
        seen, net = set(), 0
        for row in trip["money"]:
            k = row["kind"]
            require(k in {"advance", "refund", "supplement"} and k not in seen and amounts[k] == number(row["amountCents"])
                    and (row["state"] == "confirmed" or (k == "refund" and row["state"] == "pending"))
                    and bool(row["reference"]) == trip["proof"], "差旅收付款异常")
            linked(row["file"], trip["proof"])
            if row["state"] == "confirmed":
                net += -amounts[k] if k == "refund" else amounts[k]
            seen.add(k)
        require(("advance" in seen) == (loan > 0) and net == number(trip["netPaidCents"], 0)
                and (trip["state"] not in {"closed", "posting"} or net == cost), "差旅收付款不平")
        entries = {v["kind"]: number(v["amountCents"]) for v in trip["entries"]}
        valid = {k: v for k, v in amounts.items() if v > 0} if trip["state"] == "closed" else {}
        require(entries == valid and len(entries) == len(trip["entries"]), "差旅记账分录缺失或重复")
    else:
        gross = number(purchase["grossCents"])
        proof = purchase["proof"]
        allocated = {a["batchNo"]: number(a["amountCents"]) for a in purchase["allocations"]}
        applied = {a["batchNo"]: number(a["appliedCents"], 0) for a in purchase["allocations"]}
        require(type(proof) is bool and len(allocated) == len(purchase["allocations"]) and sum(allocated.values()) == gross
                and sum(applied.values()) == cost, "采购分摊汇总不符")
        remaining, net = allocated.copy(), allocated.copy()
        for c in purchase["credits"]:
            swap = c["exchange"]
            require(type(swap) is bool and bool(c["redNo"]) == proof and bool(c["replacementNo"]) == (proof and swap)
                    and (proof or not c["opinion"]), "采购票据与权限不符")
            linked(c["red"], proof)
            linked(c["replacement"], proof and swap)
            require(sum(number(row["amountCents"]) for row in c["parts"]) == number(c["amountCents"]), "红冲分摊金额不符")
            for row in c["parts"]:
                key = row["batchNo"]
                require(key in remaining and remaining[key] >= row["amountCents"], "红冲超过原票分摊金额")
                remaining[key] -= row["amountCents"]
                if not swap:
                    net[key] -= row["amountCents"]
        require(net == applied and sum(remaining.values()) == number(purchase["remainingBlueCents"], 0), "采购核销或原票余额不符")
    return expected


def verify(path, sha256=None):
    """Return the root fingerprint. Never extract, open HTML or rewrite the input ZIP."""
    with zipfile.ZipFile(path, "r") as archive:
        checks = inventory(archive)
        raw = archive.read("manifest.json")
        root = hashlib.sha256(raw).hexdigest()
        require(root == checks["manifest.json"], "manifest.json 指纹与校验清单不符")
        if sha256 is not None:
            require(root == digest(sha256), "归档根指纹与系统提供的 SHA-256 不一致")
        manifest = document(raw)
        expected, chunks = evidence_parts(manifest, archive, checks)
        appendix = archive.read("appendix.json")
        require(hashlib.sha256(appendix).hexdigest() == checks["appendix.json"], "付款附录指纹不符")
        links = document(appendix)
        require(number(links["revisionId"]) == manifest["revisionId"] and digest(links["manifestSha256"]) == root,
                "付款附录与归档版本或指纹不匹配")
        expected.update(receipts(links, checks))
        expected.update(settlements(links, manifest, checks))
        require(expected == set(checks) - FIXED, "存在归档清单或付款附录未列出的文件")

        # Hash the original bytes, not re-serialized JSON. UTF-8 characters may cross chunk boundaries.
        for name in sorted(expected | {"reviews.json", "index.html"}):
            full = hashlib.sha256()
            parts = chunks if name == "reviews.json" else [(archive.getinfo(name).file_size, checks[name])]
            with archive.open(name) as stream:
                header = HEADERS.get(name.rsplit(".", 1)[-1])
                for remaining, sha in parts:
                    part = hashlib.sha256()
                    while remaining:
                        data = stream.read(min(remaining, MIB))
                        require(data, "ZIP 文件被截断")
                        if header:
                            require(data.startswith(header), "文件类型与扩展名不一致")
                            header = None
                        remaining -= len(data)
                        full.update(data)
                        part.update(data)
                    require(part.hexdigest() == sha, "校验清单或归档分片指纹不匹配")
                require(not stream.read(1) and full.hexdigest() == checks[name], "文件长度或 SHA-256 不符")
    return root


def main():
    parser = argparse.ArgumentParser(description="只读核验校园报账档案 ZIP，无需解压")
    parser.add_argument("archive", help="档案 ZIP 文件")
    parser.add_argument("--sha256", help="从系统独立取得的归档根指纹，即 manifest.json 的 SHA-256")
    args = parser.parse_args()
    try:
        root = verify(args.archive, args.sha256)
    except Invalid as error:
        print(f"核验失败，{error}。", file=sys.stderr)
        return 1
    except (OSError, EOFError, ValueError, KeyError, TypeError, RecursionError, zipfile.BadZipFile,
            zipfile.LargeZipFile, zlib.error, NotImplementedError):
        print("核验失败，无法读取 ZIP 或档案数据格式有误。", file=sys.stderr)
        return 1
    print(f"档案文件和分片核验通过，归档根指纹为 {root}")
    print("归档证据与指定的系统指纹一致。" if args.sha256 else "未提供系统指纹，仅核验包内一致性。")
    print("付款附录、回单和索引页仅校验包内一致性，不属于归档根指纹覆盖范围。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
