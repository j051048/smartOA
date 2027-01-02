import json
from io import BytesIO
from unittest import TestCase
from zipfile import ZipFile

from scripts.deepseek_bill_check import reconcile


START = "2027-01-02T14:00:00+08:00"
SCOPE = f"private-user,{START},2027-01-02T15:00:00+08:00,deepseek-flash,deepseek-flash,"
COST = "user_id,start_time_iso,end_time_iso,model,name,wallet_type,cost,currency\n"
USAGE = ("user_id,start_time_iso,end_time_iso,model,name,api_key_name,api_key,type,"
         "price,amount,project_id,project_name\n")
ITEMS = ("request_count,,3", "input_cache_hit_tokens,0.00000002,511",
         "input_cache_miss_tokens,0.000001,822", "output_tokens,0.000004,140")


def bill(items=ITEMS, wallets=("balance,0.0013922200000000,CNY",), mixed=False):
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("cost-2027-01-02_2027-01-02.csv", COST + "".join(SCOPE + x + "\n" for x in wallets))
        rows = [SCOPE + "example,masked-key," + x + ",private-project,private-name\n" for x in items]
        if mixed:
            rows[-1] = rows[-1].replace("private-project", "project-2")
        archive.writestr("amount-2027-01-02_2027-01-02.csv", "\ufeff" + USAGE + "".join(rows))
    return data


def verify(data, **changes):
    scope = dict(start=START, model="deepseek-flash", key_name="example", requests=3, inputs=1333, outputs=140)
    return reconcile(data, **(scope | changes))


class SupplierBillTest(TestCase):
    def test_exact_hour_even_if_gateway_has_no_historic_split(self):
        result = verify(bill(), start="2027-01-02T06:00:00+00:00")
        self.assertTrue(result["matched"])
        self.assertFalse(result["cacheCompared"])
        self.assertEqual(result["computedCNY"], "0.00139222")
        self.assertEqual(result["billedCNY"], "0.0013922200000000")
        for sensitive in ("private-", "masked-key", "example"):
            self.assertNotIn(sensitive, json.dumps(result))

    def test_two_wallets_and_explicit_cache_amount(self):
        result = verify(bill(wallets=("balance,0.001,CNY", "gift,0.00039222,CNY")), hits=511)
        self.assertTrue(result["matched"] and result["cacheCompared"])

    def test_wrong_fee_tokens_and_calls_do_not_reconcile(self):
        result = verify(bill(wallets=("balance,0.00139221,CNY",)), inputs=1332, outputs=141, requests=2, hits=0)
        self.assertFalse(result["matched"])
        self.assertEqual(result["differences"],
                         ["requests", "inputTokens", "outputTokens", "cacheHitTokens", "supplierCost"])

    def test_reject_mixed_or_ambiguous_exports(self):
        for data in (bill(mixed=True), bill(items=ITEMS + ITEMS[:1]), bill(items=ITEMS[:-1]),
                     bill(wallets=("balance,0.00139222,USD",)), bill(wallets=("balance,NaN,CNY",)),
                     bill(wallets=("same,0.001,CNY", "same,0.00039222,CNY"))):
            with self.assertRaises(ValueError):
                verify(data)
        for invalid in (dict(key_name="wrong"), dict(start="2027-01-02T15:00:00+08:00"),
                        dict(start="2027-01-02T14:00:00"), dict(model="other")):
            with self.assertRaises(ValueError):
                verify(bill(), **invalid)
