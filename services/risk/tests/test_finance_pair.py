"""Bounded local finance transport. No model download or source file needed."""
import hashlib
import json
import unittest
from io import BytesIO
from unittest.mock import patch

from services.risk import finance_pair as worker
from services.risk.recognize import RecognitionError


def request(body, name=b"invoice"):
    return worker.FRAME.pack(len(body), len(name)) + name + body


def run(payload):
    output = BytesIO()
    worker._serve(BytesIO(payload), output)
    output.seek(0)
    frames = []
    while header := output.read(worker.FRAME.size):
        size, warm = worker.FRAME.unpack(header)
        digest = output.read(32)
        response = output.read(size)
        frames.append((warm, digest, json.loads(response)))
    return frames


class FinanceBatchTests(unittest.TestCase):
    def test_malformed_input_is_never_sent_to_reader(self):
        body = b"a" * 14
        for raw in (b"", b"\0", request(body)[:-1], request(body, b"unknown"),
                    request(b"a"), worker.FRAME.pack(worker.MAX_BYTES + 1, 7),
                    worker.FRAME.pack(12, 33)):
            with self.subTest(size=len(raw)), patch.object(worker, "pair") as pair:
                self.assertEqual(run(raw), [])
                pair.assert_not_called()

    def test_separate_facts_and_digests_with_hard_reuse_limit(self):
        def analyse(body, kind):
            return {"joint": {}, "kind": kind, "total": body[0]}

        inputs = [(bytes([i]) * 25, b"receipt" if i % 2 else b"invoice")
                  for i in range(worker.MAX_BATCH + 1)]
        with patch.object(worker, "_engine") as engine, patch.object(worker, "pair", side_effect=analyse) as pair:
            engine.cache_info.return_value.currsize = 1
            results = run(b"".join(request(*item) for item in inputs))
            self.assertEqual(pair.call_count, worker.MAX_BATCH)
        self.assertEqual(results, [
            (int(i + 1 < worker.MAX_BATCH), hashlib.sha256(body).digest(), analyse(body, name.decode()))
            for i, (body, name) in enumerate(inputs[:-1])
        ])

    def test_native_pdf_or_incomplete_inference_releases_process(self):
        body = b"x" * 15
        for loaded, facts in ((0, {"joint": {}}), (1, {"kind": "invoice"})):
            with patch.object(worker, "_engine") as engine, patch.object(worker, "pair", return_value=facts):
                engine.cache_info.return_value.currsize = loaded
                self.assertEqual(run(request(body) * 2), [(0, hashlib.sha256(body).digest(), facts)])

    def test_failure_stops_stream_and_does_not_echo_input(self):
        body = b"synthetic-source"
        for error, code in ((RecognitionError("document_invalid"), "document_invalid"),
                            (ValueError(body), "recognition_failed")):
            with patch.object(worker, "pair", side_effect=error):
                self.assertEqual(run(request(body) * 2), [(0, hashlib.sha256(body).digest(), {"error": code})])
        with patch.object(worker, "pair", return_value={"joint": "x" * worker.MAX_RESPONSE}):
            self.assertEqual(run(request(body) * 2),
                             [(0, hashlib.sha256(body).digest(), {"error": "document_too_large"})])
