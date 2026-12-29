"""No disk writes, inference or downloads."""

import os
from pathlib import Path
import unittest
from unittest.mock import patch

from services.risk import recognize, runtime_probe


class RuntimeProbeTest(unittest.TestCase):
    def test_explicit_cache_requires_absolute_path_and_both_models(self):
        with patch.dict(os.environ, CAMPUS_OCR_RUNTIME="relative"):
            with self.assertRaises(recognize.RecognitionError):
                recognize.model_cache()
        folder = Path("mock").absolute()
        with patch.dict(os.environ, CAMPUS_OCR_RUNTIME=str(folder)), patch.object(Path, "is_dir") as exists:
            exists.side_effect = [True, False, True, True]
            self.assertFalse(runtime_probe.ready())
            self.assertEqual(recognize.model_cache(), folder)

    @patch.object(runtime_probe, "model_cache", return_value=Path("mock"))
    @patch.object(runtime_probe, "find_spec", return_value=object())
    @patch.object(runtime_probe, "verify_model_files")
    @patch.object(runtime_probe, "version")
    def test_probe_checks_pins_files_and_imports_without_inference(self, version, verify, spec, root):
        version.return_value = "invalid"
        self.assertFalse(runtime_probe.ready())
        verify.assert_not_called()
        version.side_effect = {"paddleocr": "3.7.0", "paddlex": "3.7.2", "paddlepaddle": "3.3.1"}.__getitem__
        self.assertTrue(runtime_probe.ready())
        self.assertEqual(verify.call_count, 2)
        for name in recognize.MODEL_NAMES:
            verify.assert_any_call(name, root.return_value / "official_models" / name)
        verify.side_effect = RuntimeError("invalid checksum")
        self.assertFalse(runtime_probe.ready())
        verify.side_effect = None
        spec.return_value = None
        self.assertFalse(runtime_probe.ready())
