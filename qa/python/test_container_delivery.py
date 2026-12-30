"""Exercise the image entry point without a daemon, network, credentials or subprocesses."""
import os
import unittest
import runpy
import shutil
import subprocess
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import patch, MagicMock
from deploy import container_api as entry


class ContainerRuntime(unittest.TestCase):
    school = dict(CAMPUS_ENV="school", CAMPUS_SCHOOL_DB_HOST="127.0.0.1",
                  CAMPUS_SCHOOL_DB_PASSWORD="synthetic")
    demo = dict(CAMPUS_ENV="demo", CAMPUS_DEMO_DB_HOST="demo-db", CAMPUS_MYSQL_PASSWORD="synthetic")

    def test_remote_requires_verified_identity_unless_explicit_rehearsal(self):
        remote = self.school | {"CAMPUS_SCHOOL_DB_HOST": "school-db"}
        with self.assertRaises(SystemExit):
            entry.configure(dict(remote), [])
        trusted = remote | {"CAMPUS_SCHOOL_DB_CA": os.path.abspath(__file__)}
        entry.configure(trusted, [])
        self.assertEqual(trusted["CAMPUS_SCHOOL_DB_TLS"], "VERIFY_IDENTITY")
        entry.configure(remote | {"CAMPUS_ALLOW_TEST_DB_TLS": "1"}, [])
        with self.assertRaises(SystemExit):
            entry.configure(self.demo | {"CAMPUS_ADMIN_TOTP_SECRET": "test"}, [])

    @unittest.skipUnless(shutil.which("openssl"), "OpenSSL CLI needed for disposable container CA")
    def test_certificate_fixture_matches_only_the_intended_database(self):
        probe = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/container-check.py"))
        with TemporaryDirectory() as tmp:
            tls = probe["certificates"](Path(tmp))
            self.assertFalse((tls / "issuer.key").exists())
            for host, ca, ok in (("private-db", "issuer", True), ("wrong-db", "issuer", False),
                                 ("private-db", "untrusted", False)):
                result = subprocess.run(["openssl", "verify", "-verify_hostname", host, "-CAfile",
                                         ca + ".crt", "server.crt"], cwd=tls, capture_output=True)
                self.assertEqual(result.returncode == 0, ok)

    def test_explicit_profiles_and_no_legacy_dsn(self):
        for mode, expected in [(self.demo, "1"), (self.school, "2")]:
            env = dict(mode)
            entry.configure(env, [])
            self.assertEqual(env["CAMPUS_OCR_MAX_CONCURRENCY"], expected)
            self.assertEqual(env["SPRING_PROFILES_ACTIVE"], env["CAMPUS_ENV"])
            self.assertEqual(env["CAMPUS_CONTAINER"], "true")
        for env in ({}, {"CAMPUS_ENV": "development"}, self.school | self.demo,
                    self.school | {"SPRING_DATASOURCE_URL": "old"},
                    self.school | {"CAMPUS_SCHOOL_MIGRATION_PASSWORD": "test"},
                    self.school | {"CAMPUS_SCHOOL_DB_TLS": "DISABLED"},
                    self.school | {"CAMPUS_SCHOOL_DB_TLS": "VERIFY_IDENTITY"},
                    self.school | {"CAMPUS_SCHOOL_INITIAL_PASSWORD": "test"},
                    self.demo | {"CAMPUS_WECHAT_SECRET": "test"},
                    self.demo | {"JAVA_OPTS": "-jar other.jar"},
                    self.demo | {"CAMPUS_RISK_HOST": "external.invalid"}):
            with self.assertRaises(SystemExit):
                entry.configure(env, [])

    @patch.object(entry.signal, "signal")
    @patch.object(entry.subprocess, "Popen")
    def test_early_risk_exit_stops_api_and_does_not_inherit_credentials(self, launch, _):
        risk, api = MagicMock(), MagicMock()
        risk.poll.return_value = 7
        api.poll.return_value = None
        launch.side_effect = [risk, api]
        with patch.dict(os.environ, self.school, clear=True):
            self.assertEqual(entry.serve([]), 1)
        self.assertFalse(any(k.startswith("CAMPUS_") for k in launch.call_args_list[0].kwargs["env"]))
        self.assertIn("CAMPUS_SCHOOL_DB_PASSWORD", launch.call_args.kwargs["env"])
        api.terminate.assert_called_once()

    @patch.object(entry.signal, "signal")
    @patch.object(entry.subprocess, "Popen")
    def test_only_java_runs_for_initialization(self, launch, _):
        task = ["--initialize-school"]
        for env in (self.school, self.demo):
            with self.assertRaises(SystemExit):
                entry.configure(dict(env), task)
        launch.return_value.poll.return_value = 0
        launch.return_value.returncode = 0
        with patch.dict(os.environ, self.school | {"CAMPUS_SCHOOL_INITIAL_PASSWORD": "test"}, clear=True):
            self.assertEqual(entry.serve(task), 0)
        launch.assert_called_once()
        self.assertEqual(launch.call_args.args[0][-1], task[0])
