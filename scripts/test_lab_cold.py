"""Check all production recipes without a Docker daemon or network."""
from pathlib import Path
from runpy import run_path
import unittest

ROOT = Path(__file__).resolve().parents[1]
recipe = run_path(str(ROOT / "scripts/lab-cold.py"))["recipe"]


def source(role):
    return (ROOT / "deploy" / ("Dockerfile." + role)).read_text(encoding="utf-8")


class ColdBuild(unittest.TestCase):
    def test_eight_recipes(self):
        for regional in (False, True):
            for role in ("api", "web", "backup", "migrate"):
                with self.subTest(role=role, regional=regional):
                    generated = recipe(role, source(role), regional)
                    self.assertNotIn("type=cache", generated)
                    self.assertEqual(generated.count("--mount"), int(role == "api"))
                    if role == "api":
                        self.assertIn("COPY --chmod=0444 services/risk/tests/digital_invoice_fixture.py /fixture.py", generated)
                        self.assertIn("from=preview,source=/fixture.py", generated)
                        self.assertIn("check_cjk_preview()", generated)
                        self.assertIn("runtime_probe check", generated)
                        self.assertIn("--no-cache-dir --require-hashes", generated)
                        self.assertEqual("mirrors.aliyun.com" in generated, regional)
                    if role == "web":
                        self.assertEqual("registry.npmmirror.com" in generated, regional)

    def test_approved_probe_cannot_drift(self):
        original = source("api")
        for old, new in (
            ("services/risk/tests/digital_invoice_fixture.py", "services/risk/other.py"),
            ("--chmod=0444", "--chmod=0600"),
            ("source=/fixture.py", "source=."),
            ("target=/app/preview_check.py", "target=/app/preview_check.py,rw"),
            ("target=/app/preview_check.py", "target=/app/other.py"),
            ("type=bind", "type=bind,from=build"),
            ("USER campus", "USER root"),
            ("check_cjk_preview()", "pass"),
        ):
            with self.subTest(change=new), self.assertRaisesRegex(ValueError, "preview mount"):
                recipe("api", original.replace(old, new), False)

    def test_no_other_mounts(self):
        for flag in ("--mount=type=secret,id=test", "--mount=type=ssh", "--mount=type=bind,target=/tmp",
                     "--mount=type=cache,target=/tmp", "--MOunt=type=tmpfs", "--mo\\\nunt=type=ssh"):
            with self.subTest(flag=flag), self.assertRaisesRegex(ValueError, "new build mounts"):
                recipe("api", source("api") + "\nRUN " + flag + " true\n", True)
        probe = source("api").split("\nUSER campus\n", 1)[1].split("\nRUN java", 1)[0]
        for role in ("api", "web"):
            with self.subTest(role=role), self.assertRaises(ValueError):
                recipe(role, source(role) + "\nUSER campus\n" + probe + "\n", False)


if __name__ == "__main__":
    unittest.main()
