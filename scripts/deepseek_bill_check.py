"""Read a filtered DeepSeek usage ZIP locally. Never emit account, project or key data."""
import argparse
import csv
from datetime import datetime, timedelta
from decimal import Decimal, localcontext
from io import StringIO
import json
import re
import sys
from zipfile import BadZipFile, ZipFile


INPUTS = ("input_cache_hit_tokens", "input_cache_miss_tokens")
TOKENS = (*INPUTS, "output_tokens")
LIMIT = 8 * 1024 * 1024


def check(ok):
    if not ok:
        raise ValueError("invalid or ambiguous billing scope")


def number(text):
    check(re.fullmatch(r"[0-9]{1,14}(?:\.[0-9]{1,20})?", text))
    return Decimal(text)


def rows(archive, prefix):
    files = [entry for entry in archive.infolist()
             if re.fullmatch(prefix + r"-[0-9_-]+\.csv", entry.filename)]
    check(len(files) == 1 and 0 < files[0].file_size <= LIMIT)
    with archive.open(files[0]) as stream:
        raw = stream.read(LIMIT + 1)
    check(len(raw) <= LIMIT)
    reader = csv.DictReader(StringIO(raw.decode("utf-8-sig")), strict=True)
    check(reader.fieldnames and len(set(reader.fieldnames)) == len(reader.fieldnames))
    for row in reader:
        check(None not in row and None not in row.values())
        yield row


def reconcile(path, *, start, model, key_name, requests, inputs, outputs, hits=None):
    """One isolated project/key, one model and one hourly interval. No per-request allocation."""
    hour = datetime.fromisoformat(start)
    check(hour.utcoffset() is not None and not (hour.minute or hour.second or hour.microsecond))
    check(requests > 0 and inputs > 0 and outputs > 0 and key_name and model)

    def in_scope(row):
        if datetime.fromisoformat(row["start_time_iso"]) != hour:
            return False
        check(datetime.fromisoformat(row["end_time_iso"]) == hour + timedelta(hours=1))
        check(row["model"] == model and row["name"] == model)
        return True

    # The cost CSV has no API key column. Never attribute a mixed export to one key.
    with ZipFile(path) as archive, localcontext() as ctx:
        ctx.prec = 60
        check(len(archive.infolist()) == 2)
        usage = [row for row in rows(archive, "amount") if in_scope(row)]
        costs = [row for row in rows(archive, "cost") if in_scope(row)]
        check(usage and costs)
        check(len({(r["user_id"], r["project_id"], r["api_key"], r["api_key_name"]) for r in usage}) == 1)
        check(usage[0]["api_key_name"] == key_name and usage[0]["api_key"] and usage[0]["user_id"])
        amounts, fees = {}, {}
        for row in usage:
            kind = row["type"]
            check(kind in (*TOKENS, "request_count") and kind not in amounts)
            check(re.fullmatch(r"[0-9]{1,14}", row["amount"]))
            amounts[kind] = int(row["amount"])
            if kind in TOKENS:
                fees[kind] = number(row["price"]) * amounts[kind]
            else:
                check(not row["price"] or number(row["price"]) == 0)
        # Some exports omit a zero bucket. Require the observed totals to match the gateway.
        check("request_count" in amounts and "output_tokens" in amounts and any(k in amounts for k in INPUTS))
        check(all(r["user_id"] == usage[0]["user_id"] and r["currency"] == "CNY" for r in costs))
        check(len({r["wallet_type"] for r in costs}) == len(costs))
        actual = sum(number(r["cost"]) for r in costs)
        computed = sum(fees.values())
        differences = []
        if amounts["request_count"] != requests:
            differences.append("requests")
        if sum(amounts.get(k, 0) for k in INPUTS) != inputs:
            differences.append("inputTokens")
        if amounts["output_tokens"] != outputs:
            differences.append("outputTokens")
        if hits is not None and amounts.get(INPUTS[0]) != hits:
            differences.append("cacheHitTokens")
        if actual != computed:
            differences.append("supplierCost")
        return dict(scope="hour", start=hour.isoformat(), matched=not differences, differences=differences,
                    usage=amounts, cacheCompared=hits is not None,
                    componentCNY={k: format(v, "f") for k, v in fees.items()},
                    computedCNY=format(computed, "f"), billedCNY=format(actual, "f"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path")
    parser.add_argument("--start", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--key-name", required=True, help="Display label only. Never supply a key.")
    for option in ("requests", "inputs", "outputs", "hits"):
        parser.add_argument("--" + option, type=int, required=option != "hits")
    try:
        report = reconcile(**vars(parser.parse_args()))
    except (BadZipFile, OSError, KeyError, ValueError, TypeError, OverflowError, RuntimeError, csv.Error):
        sys.exit("Cannot verify this export. Check the hour, single key, model, format and currency.")
    print(json.dumps(report, indent=2))
    sys.exit(0 if report["matched"] else 1)
