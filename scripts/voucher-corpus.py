"""Score anonymized reconstructions of observed errors. Never copy real vouchers to Git."""
from pathlib import Path
import json
import runpy
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from services.risk.tests.digital_invoice_fixture import invoice_cells, native_pdf

evaluate = runpy.run_path(str(ROOT / "scripts/verify-vouchers.py"))["evaluate"]


def prepare(directory):
    samples = []
    for index, name in enumerate(("教学设备运输及安装", "设备安装", "教学设备运输及安装"), 1):
        number = "2690000000123456789" + str(index)
        cells = invoice_cells(number)
        if index == 2:
            parts = {"*生活服务*教学设备": "*生活服务**安装服", "运输及安装": "务*设备安装"}
            cells = [(x, y, parts.get(text, text)) for x, y, text in cells]
            cells += [(32, -450, "页外尾注"), (960, 97, "价税合计￥9999.99")]
        if index == 3:
            # The reading order of native PDF objects need not follow their visual positions.
            cells.reverse()
        file = "replay-" + str(index) + ".pdf"
        (directory / file).write_bytes(native_pdf(cells, width=915, height=480, font=10))
        samples.append({"file": file, "expected": {
            "kind": "invoice", "number": number, "invoiceCode": None, "date": "2026-12-29",
            "buyer": "示范实验学校", "seller": "示例商贸部",
            "netCents": 247525, "taxCents": 2475, "totalCents": 250000,
            "lines": [{"name": name, "quantity": "1", "unitPrice": "2475.24752475248",
                       "amountCents": 247525, "taxRate": "1", "taxCents": 2475}]
        }})
    manifest = directory / "labels.json"
    manifest.write_text(json.dumps(samples), encoding="utf8")
    return manifest


if __name__ == "__main__":
    if len(sys.argv) != 1:
        sys.exit("Use verify-vouchers.py for separately authorized local samples.")
    with tempfile.TemporaryDirectory() as folder:
        report, passed = evaluate(prepare(Path(folder)))
    print(json.dumps({"dataset": "reconstructed-v1", **report}, ensure_ascii=True))
    sys.exit(0 if passed else 1)
