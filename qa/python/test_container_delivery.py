"""Exercise the image entry point without a daemon, network, credentials or subprocesses."""
import os
import unittest
import runpy
import shutil
import socket
import ssl
import subprocess
import threading
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import patch, MagicMock
from deploy import container_api as entry


ROOT = Path(__file__).resolve().parents[2]


def read_env_template(name):
    values = {}
    path = ROOT / "deploy" / name
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if separator != "=" or not key or key != key.strip() or key in values:
            raise AssertionError(f"{name}:{number} is not a unique plain KEY=value line")
        values[key] = value.strip()
    return values


class ContainerRuntime(unittest.TestCase):
    school = dict(CAMPUS_ENV="school", CAMPUS_SCHOOL_DB_HOST="127.0.0.1",
                  CAMPUS_SCHOOL_DB_PASSWORD="synthetic")
    demo = dict(CAMPUS_ENV="demo", CAMPUS_DEMO_DB_HOST="demo-db", CAMPUS_MYSQL_PASSWORD="synthetic")
    gateway = dict(CAMPUS_AI_ENABLED="1", CAMPUS_COMPANY_AI_URL="https://gateway.invalid:8443/gateway/v1",
                   CAMPUS_COMPANY_AI_KEY="sk_oa_" + "x" * 43)

    def test_customer_service_only_accepts_dedicated_pair_on_running_school_api(self):
        pair = dict(CAMPUS_SERVICE_KEY="sk_svc_" + "x" * 43,
                    CAMPUS_SERVICE_URL="https://remote.invalid:8443/service/v1")
        for role in (self.school, self.school | self.gateway):
            env = role | pair
            entry.configure(env, [])
            self.assertEqual(env["CAMPUS_SERVICE_KEY"], pair["CAMPUS_SERVICE_KEY"])
        for role, args in ((self.demo, []),
                           (self.school | {"CAMPUS_SCHOOL_INITIAL_PASSWORD": "test"}, ["--initialize-school"])):
            with self.assertRaises(entry.ConfigurationRejected):
                entry.configure(role | pair, args)
        for change in ({"CAMPUS_SERVICE_KEY": self.gateway["CAMPUS_COMPANY_AI_KEY"]},
                       {"CAMPUS_SERVICE_KEY": ""}, {"CAMPUS_SERVICE_URL": ""},
                       {"CAMPUS_SERVICE_URL": "http://remote.invalid/service/v1"},
                       {"CAMPUS_SERVICE_URL": "https://user@remote.invalid/service/v1"},
                       {"CAMPUS_SERVICE_URL": self.gateway["CAMPUS_COMPANY_AI_URL"]}):
            with self.assertRaises(entry.ConfigurationRejected) as raised:
                entry.configure(self.school | pair | change, [])
            self.assertNotIn(pair["CAMPUS_SERVICE_KEY"], str(raised.exception))
            self.assertNotIn(self.gateway["CAMPUS_COMPANY_AI_KEY"], str(raised.exception))

    def test_gateway_credentials_are_limited_to_the_enabled_school_api(self):
        valid = self.school | self.gateway | {"CAMPUS_AI_SCENES": "guide,contract"}
        env = dict(valid)
        entry.configure(env, [])
        self.assertEqual(env["CAMPUS_COMPANY_AI_KEY"], valid["CAMPUS_COMPANY_AI_KEY"])
        disabled = valid | {"CAMPUS_AI_ENABLED": "0"}
        entry.configure(disabled, [])
        self.assertFalse(any(k.startswith("CAMPUS_COMPANY_AI_") for k in disabled))
        for key in ("CAMPUS_COMPANY_AI_URL", "CAMPUS_COMPANY_AI_KEY"):
            conf = {key: valid[key]}
            for role, args in ((self.demo, []),
                               (self.school | {"CAMPUS_SCHOOL_INITIAL_PASSWORD": "test"}, ["--initialize-school"])):
                with self.assertRaises(entry.ConfigurationRejected) as raised:
                    entry.configure(role | conf, args)
                self.assertIn(key, str(raised.exception))
                self.assertNotIn(valid[key], str(raised.exception))
        for prefix in ("", "A_", "B_", "C_"):
            for suffix in ("API_KEY", "BASE_URL", "MODELS", "CHAT_MODEL"):
                with self.assertRaises(entry.ConfigurationRejected) as raised:
                    entry.configure(valid | {"CAMPUS_AI_" + prefix + suffix: "developer-secret"}, [])
                self.assertNotIn("developer-secret", str(raised.exception))

    def test_gateway_validation_catches_bad_config_without_echo_or_network(self):
        valid = self.school | self.gateway
        for url in ("https://example.invalid/gateway/v1/", "https://127.0.0.1:18487/gateway/v1",
                    "https://[::1]/gateway/v1"):
            entry.configure(valid | {"CAMPUS_COMPANY_AI_URL": url}, [])
        cases = [{"CAMPUS_COMPANY_AI_URL": url} for url in (
            "", "http://plain.invalid/gateway/v1", "https://user:secret@example.invalid/gateway/v1",
            "https://example.invalid:65536/gateway/v1", "https://example.invalid:0/gateway/v1",
            "https://[bad/gateway/v1", "https://example.invalid/gateway/v1?debug=secret",
            "https://example.invalid/gateway/v1#secret", "https://example.invalid/gateway/v1/advice")]
        cases.extend([{"CAMPUS_AI_ENABLED": "yes"}, {"CAMPUS_COMPANY_AI_KEY": "secret"},
                      {"CAMPUS_AI_SCENES": "guide,invalid"}, {"CAMPUS_AI_SCENES": "guide,guide"},
                      {"CAMPUS_AI_MAX_CONCURRENCY": "9"}, {"CAMPUS_AI_TIMEOUT_SECONDS": "121"},
                      {"CAMPUS_AI_REQUESTS_PER_MINUTE": "0"}])
        for case in cases:
            with self.assertRaises(entry.ConfigurationRejected) as raised:
                entry.configure(valid | case, [])
            self.assertIn(next(iter(case)), str(raised.exception))
            self.assertNotIn("secret", str(raised.exception))
            self.assertNotIn(valid["CAMPUS_COMPANY_AI_KEY"], str(raised.exception))
        with self.assertRaises(entry.ConfigurationRejected) as missing:
            entry.configure(self.school | {"CAMPUS_AI_ENABLED": "1"}, [])
        self.assertEqual({k for k, reason in missing.exception.issues},
                         {"CAMPUS_COMPANY_AI_URL", "CAMPUS_COMPANY_AI_KEY"})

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

    def test_local_ocr_reuse_switch(self):
        for profile in (self.demo, self.school):
            for value in ("true", "false"):
                env = profile | {"CAMPUS_OCR_REUSE_MODEL": value}
                entry.configure(env, [])
                self.assertEqual(env["CAMPUS_OCR_REUSE_MODEL"], value)
            with self.assertRaises(SystemExit):
                entry.configure(profile | {"CAMPUS_OCR_REUSE_MODEL": "1"}, [])

    def test_explicit_profiles_and_no_legacy_dsn(self):
        for mode, expected in [(self.demo, "1"), (self.school, "2")]:
            env = dict(mode)
            entry.configure(env, [])
            self.assertEqual(env["CAMPUS_OCR_MAX_CONCURRENCY"], expected)
            self.assertEqual(env["CAMPUS_OCR_REUSE_MODEL"], "true")
            self.assertEqual(env["SPRING_PROFILES_ACTIVE"], env["CAMPUS_ENV"])
            self.assertEqual(env["CAMPUS_CONTAINER"], "true")
        for env in ({}, {"CAMPUS_ENV": "development"}, self.school | self.demo,
                    self.school | {"SPRING_DATASOURCE_URL": "old"},
                    self.school | {"CAMPUS_SCHOOL_MIGRATION_PASSWORD": "test"},
                    self.school | {"CAMPUS_SCHOOL_DB_TLS": "DISABLED"},
                    self.school | {"CAMPUS_SCHOOL_DB_TLS": "VERIFY_IDENTITY"},
                    self.school | {"CAMPUS_AI_LEGACY_DEFAULT": "true"},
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
        with patch.dict(os.environ, self.school | self.gateway, clear=True):
            self.assertEqual(entry.serve([]), 1)
        self.assertFalse(any(k.startswith("CAMPUS_") for k in launch.call_args_list[0].kwargs["env"]))
        self.assertIn("CAMPUS_SCHOOL_DB_PASSWORD", launch.call_args.kwargs["env"])
        self.assertEqual(launch.call_args.kwargs["env"]["CAMPUS_COMPANY_AI_KEY"], self.gateway["CAMPUS_COMPANY_AI_KEY"])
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

    def test_reports_every_configuration_problem_without_leaking_values_or_mutating_env(self):
        env = self.demo | {
            "SPRING_PROFILES_ACTIVE": "school",
            "SPRING_DATASOURCE_URL": "jdbc:mysql://secret-host/db",
            "JAVA_OPTS": "-Xmx512m -Dpassword=hidden",
            "CAMPUS_RISK_PORT": "0",
            "CAMPUS_RISK_HOST": "http://bad host",
            "CAMPUS_WECHAT_SECRET": "do-not-print",
            "CAMPUS_DEMO_DB_PORT": "70000",
        }
        before = dict(env)
        with self.assertRaises(entry.ConfigurationRejected) as raised:
            entry.configure(env, [])
        keys = {key for key, _ in raised.exception.issues}
        self.assertTrue({
            "SPRING_PROFILES_ACTIVE", "SPRING_DATASOURCE_URL", "JAVA_OPTS",
            "CAMPUS_RISK_PORT", "CAMPUS_RISK_HOST", "CAMPUS_WECHAT_SECRET",
            "CAMPUS_DEMO_DB_PORT",
        }.issubset(keys))
        message = str(raised.exception)
        self.assertIn("DEPLOY_CONFIG_ERROR: JAVA_OPTS", message)
        self.assertNotIn("do-not-print", message)
        self.assertNotIn("secret-host", message)
        self.assertEqual(env, before)

    def test_missing_mode_still_checks_profile_and_legacy_overrides(self):
        env = {"SPRING_PROFILES_ACTIVE": "production", "SPRING_DATASOURCE_URL": "jdbc:mysql://old"}
        with self.assertRaises(entry.ConfigurationRejected) as raised:
            entry.configure(env, [])
        self.assertEqual({key for key, _ in raised.exception.issues},
                         {"CAMPUS_ENV", "SPRING_PROFILES_ACTIVE", "SPRING_DATASOURCE_URL"})
        self.assertEqual(env, {"SPRING_PROFILES_ACTIVE": "production",
                               "SPRING_DATASOURCE_URL": "jdbc:mysql://old"})

    def test_school_initialization_password_is_non_empty_only_for_initialization(self):
        blank = self.school | {"CAMPUS_SCHOOL_INITIAL_PASSWORD": "   "}
        with self.assertRaises(entry.ConfigurationRejected) as raised:
            entry.configure(dict(blank), ["--initialize-school"])
        self.assertEqual([key for key, _ in raised.exception.issues],
                         ["CAMPUS_SCHOOL_INITIAL_PASSWORD"])
        env = dict(blank)
        entry.configure(env, [])
        self.assertNotIn("CAMPUS_SCHOOL_INITIAL_PASSWORD", env)
        env = self.school | {"CAMPUS_SCHOOL_INITIAL_PASSWORD": "synthetic"}
        entry.configure(env, ["--initialize-school"])
        self.assertEqual(env["CAMPUS_SCHOOL_INITIAL_PASSWORD"], "synthetic")
        env = dict(self.demo | {"JAVA_OPTS": "-Xmx1g"})
        self.assertEqual(entry.configure(env, []), ("127.0.0.1", "8010", ["-Xmx1g"]))
        self.assertNotIn("JAVA_OPTS", env)
        legacy = self.school | {"CAMPUS_AI_LEGACY_DEFAULT": "0"}
        entry.configure(legacy, [])
        self.assertNotIn("CAMPUS_AI_LEGACY_DEFAULT", legacy)
        with self.assertRaises(entry.ConfigurationRejected):
            entry.configure(self.school | {"CAMPUS_AI_LEGACY_DEFAULT": "1"}, [])

    def test_config_command_is_diagnostics_only(self):
        with patch.dict(os.environ, self.demo, clear=True):
            out, err = StringIO(), StringIO()
            with redirect_stdout(out), redirect_stderr(err):
                self.assertEqual(entry.config_command([]), 0)
            self.assertEqual(out.getvalue().strip(), "DEPLOY_CONFIG_OK: mode=demo task=serve")
            self.assertEqual(err.getvalue(), "")
        bad = self.demo | {"SPRING_DATASOURCE_URL": "jdbc:mysql://hidden", "JAVA_OPTS": "-Dsecret=hidden"}
        with patch.dict(os.environ, bad, clear=True):
            out, err = StringIO(), StringIO()
            with redirect_stdout(out), redirect_stderr(err):
                self.assertEqual(entry.config_command([]), 1)
            self.assertEqual(out.getvalue(), "")
            self.assertIn("DEPLOY_CONFIG_ERROR: SPRING_DATASOURCE_URL", err.getvalue())
            self.assertIn("DEPLOY_CONFIG_ERROR: JAVA_OPTS", err.getvalue())
            self.assertNotIn("hidden", err.getvalue())
        with patch.dict(os.environ, self.school | {"CAMPUS_SCHOOL_INITIAL_PASSWORD": "synthetic"}, clear=True):
            out = StringIO()
            with redirect_stdout(out):
                self.assertEqual(entry.config_command(["--initialize-school"]), 0)
            self.assertEqual(out.getvalue().strip(),
                             "DEPLOY_CONFIG_OK: mode=school task=initialize-school")

    def test_legacy_ca_plus_required_keeps_identity_verification_and_warns(self):
        with TemporaryDirectory() as tmp:
            ca = Path(tmp, "ca.pem")
            ca.write_text("synthetic CA placeholder", encoding="utf-8")
            remote = self.school | {"CAMPUS_SCHOOL_DB_HOST": "private-db", "CAMPUS_SCHOOL_DB_CA": str(ca)}
            for tls in ("DISABLED", "PREFERRED", "verify_identity"):
                with self.assertRaises(SystemExit):
                    entry.configure(dict(remote | {"CAMPUS_SCHOOL_DB_TLS": tls}), [])
            legacy = dict(remote | {"CAMPUS_SCHOOL_DB_TLS": "REQUIRED"})
            entry.configure(legacy, [])
            self.assertEqual(legacy["CAMPUS_SCHOOL_DB_TLS"], "VERIFY_IDENTITY")
            with patch.dict(os.environ, remote | {"CAMPUS_SCHOOL_DB_TLS": "REQUIRED"}, clear=True):
                out, err = StringIO(), StringIO()
                with redirect_stdout(out), redirect_stderr(err):
                    self.assertEqual(entry.config_command([]), 0)
                self.assertEqual(out.getvalue().strip(), "DEPLOY_CONFIG_OK: mode=school task=serve")
                self.assertIn("DEPLOY_CONFIG_WARNING:", err.getvalue())
                self.assertIn("VERIFY_IDENTITY", err.getvalue())
                self.assertNotIn("synthetic", err.getvalue())
            with patch.dict(os.environ, remote, clear=True):
                out, err = StringIO(), StringIO()
                with redirect_stdout(out), redirect_stderr(err):
                    self.assertEqual(entry.config_command([]), 0)
                self.assertEqual(err.getvalue(), "")

    def test_probe_reports_success_and_failure_without_network_or_secrets(self):
        with TemporaryDirectory() as tmp:
            ca = Path(tmp, "ca.pem")
            ca.write_text("synthetic CA placeholder", encoding="utf-8")
            env = self.school | {"CAMPUS_SCHOOL_DB_HOST": "private-db", "CAMPUS_SCHOOL_DB_CA": str(ca)}
            with patch.dict(os.environ, env, clear=True), \
                    patch.object(entry, "probe_database", return_value={"tls": "VERIFY_IDENTITY", "host": "private-db", "port": 3306}):
                out, err = StringIO(), StringIO()
                with redirect_stdout(out), redirect_stderr(err):
                    self.assertEqual(entry.config_command(["--probe-db"]), 0)
                self.assertEqual(out.getvalue().splitlines(), [
                    "DEPLOY_CONFIG_OK: mode=school task=serve",
                    "DEPLOY_PROBE_OK: tls=VERIFY_IDENTITY host=private-db port=3306",
                ])
                self.assertEqual(err.getvalue(), "")
            with patch.dict(os.environ, env, clear=True), \
                    patch.object(entry, "probe_database", side_effect=entry.DatabaseProbeError("TLS certificate verification failed")):
                out, err = StringIO(), StringIO()
                with redirect_stdout(out), redirect_stderr(err):
                    self.assertEqual(entry.config_command(["--probe-db"]), 1)
                self.assertIn("DEPLOY_PROBE_ERROR: TLS certificate verification failed", err.getvalue())
                self.assertNotIn("synthetic", err.getvalue())
            with patch.dict(os.environ, env, clear=True):
                out, err = StringIO(), StringIO()
                with redirect_stdout(out), redirect_stderr(err):
                    self.assertEqual(entry.config_command(["--probe-db", "--probe-db"]), 1)
                self.assertIn("CONTAINER_TASK", err.getvalue())
            with self.assertRaises(entry.DatabaseProbeError) as raised:
                entry.probe_database({"CAMPUS_ENV": "development"})
            self.assertIn("CAMPUS_ENV", str(raised.exception))

    @unittest.skipUnless(shutil.which("openssl"), "OpenSSL CLI needed for disposable container CA")
    def test_real_mysql_tls_probe_checks_chain_and_hostname_san(self):
        fixture = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/container-check.py"))
        with TemporaryDirectory() as tmp:
            tls = fixture["certificates"](Path(tmp))
            server_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            server_ctx.load_cert_chain(tls / "server.crt", tls / "server.key")
            handshake = b"\x0a" + b"8.4.0-test\x00" + b"\x00" * 20
            real_connect = socket.create_connection

            def probe_once(host, ca_name):
                listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                listener.settimeout(5)
                listener.bind(("127.0.0.1", 0))
                listener.listen(1)
                server_errors = []

                def serve_one():
                    try:
                        conn, _ = listener.accept()
                        conn.settimeout(5)
                        conn.sendall(len(handshake).to_bytes(3, "little") + b"\x00" + handshake)
                        header = conn.recv(4)
                        requested = int.from_bytes(header[:3], "little") if len(header) == 4 else 0
                        received = 0
                        while received < requested:
                            chunk = conn.recv(requested - received)
                            if not chunk:
                                break
                            received += len(chunk)
                        with server_ctx.wrap_socket(conn, server_side=True):
                            pass
                    except OSError as error:
                        server_errors.append(error)
                    finally:
                        listener.close()

                thread = threading.Thread(target=serve_one, daemon=True)
                thread.start()
                env = {"CAMPUS_ENV": "school", "CAMPUS_SCHOOL_DB_HOST": host,
                       "CAMPUS_SCHOOL_DB_PORT": "3306", "CAMPUS_SCHOOL_DB_CA": str(tls / (ca_name + ".crt"))}
                with patch.object(entry.socket, "create_connection",
                                  lambda target, timeout: real_connect(("127.0.0.1", listener.getsockname()[1]), timeout=timeout)):
                    try:
                        return entry.probe_database(env, timeout=3.0)
                    finally:
                        thread.join(timeout=5)

            self.assertEqual(probe_once("private-db", "issuer"), {"host": "private-db", "port": 3306, "tls": "VERIFY_IDENTITY"})
            with self.assertRaises(entry.DatabaseProbeError) as wrong_host:
                probe_once("wrong-db", "issuer")
            self.assertIn("SAN", str(wrong_host.exception))
            with self.assertRaises(entry.DatabaseProbeError):
                probe_once("private-db", "untrusted")
            self.assertNotIn("synthetic", str(wrong_host.exception))


class CoolifyDelivery(unittest.TestCase):
    def test_demo_template_is_minimal_and_accepted_by_the_entrypoint(self):
        template = read_env_template("coolify.demo.env.example")
        self.assertEqual(template, {
            "CAMPUS_ENV": "demo",
            "CAMPUS_DEMO_DB_HOST": "",
            "CAMPUS_DEMO_DB_PORT": "3306",
            "CAMPUS_MYSQL_PASSWORD": "",
            "CAMPUS_OCR_MAX_CONCURRENCY": "1",
            "CAMPUS_OCR_REUSE_MODEL": "true",
        })
        env = template | {"CAMPUS_DEMO_DB_HOST": "demo-db", "CAMPUS_MYSQL_PASSWORD": "synthetic"}
        entry.configure(env, [])
        self.assertEqual(env["SPRING_PROFILES_ACTIVE"], "demo")
        self.assertEqual(env["CAMPUS_OCR_MAX_CONCURRENCY"], "1")
        self.assertNotIn("CAMPUS_SCHOOL_DB_HOST", env)

    def test_school_template_keeps_job_credentials_and_tls_out_of_the_api(self):
        template = read_env_template("coolify.school.env.example")
        self.assertEqual(template, {
            "CAMPUS_ENV": "school",
            "CAMPUS_SCHOOL_CODE": "",
            "CAMPUS_SCHOOL_DB_HOST": "",
            "CAMPUS_SCHOOL_DB_PORT": "3306",
            "CAMPUS_SCHOOL_DB_USER": "",
            "CAMPUS_SCHOOL_DB_PASSWORD": "",
            "CAMPUS_SCHOOL_DB_CA": "/run/secrets/school-db-ca",
            "CAMPUS_OCR_MAX_CONCURRENCY": "2",
            "CAMPUS_OCR_REUSE_MODEL": "true",
            "CAMPUS_ALERT_QUEUE_AGE_SECONDS": "600",
            "CAMPUS_ALERT_FAILURES": "3",
            "CAMPUS_AI_ENABLED": "0",
        })
        env = template | {
            "CAMPUS_SCHOOL_CODE": "schooltest",
            "CAMPUS_SCHOOL_DB_HOST": "private-db",
            "CAMPUS_SCHOOL_DB_USER": "school_api",
            "CAMPUS_SCHOOL_DB_PASSWORD": "synthetic",
        }
        class ContainerPath:
            def __init__(self, value):
                self.value = str(value)

            def is_absolute(self):
                return self.value.startswith("/")

            def is_file(self):
                return self.value == "/run/secrets/school-db-ca"

        # The template targets the Linux container image; do not judge its CA path with Windows drive rules.
        with patch.object(entry, "Path", ContainerPath):
            entry.configure(env, [])
        self.assertEqual(env["SPRING_PROFILES_ACTIVE"], "school")
        self.assertEqual(env["CAMPUS_SCHOOL_DB_TLS"], "VERIFY_IDENTITY")
        self.assertEqual(env["CAMPUS_OCR_MAX_CONCURRENCY"], "2")
        self.assertNotIn("CAMPUS_SCHOOL_DB_TLS", template)
        self.assertNotIn("CAMPUS_ALLOW_TEST_DB_TLS", template)
        self.assertNotIn("CAMPUS_AI_API_KEY", template)
        for name in ("coolify.school.env.example", "school.env.example"):
            raw = (ROOT / "deploy" / name).read_text(encoding="utf-8")
            self.assertIn("# CAMPUS_COMPANY_AI_URL=", raw)
            self.assertIn("# CAMPUS_COMPANY_AI_KEY=", raw)
            self.assertNotIn("CAMPUS_AI_API_KEY", raw)
            self.assertNotIn("CAMPUS_COMPANY_AI_KEY", read_env_template(name))
        for key in template:
            self.assertFalse(key.startswith((
                "CAMPUS_SCHOOL_MIGRATION_", "CAMPUS_SCHOOL_BACKUP_", "CAMPUS_SCHOOL_DB_ADMIN_",
                "CAMPUS_DEMO_", "CAMPUS_MYSQL_", "CAMPUS_WECHAT_", "CAMPUS_OFFICIAL_",
            )), key)
            self.assertNotIn(key, {
                "CAMPUS_SCHOOL_INITIAL_PASSWORD", "CAMPUS_SCHOOL_NAME", "CAMPUS_SCHOOL_ADMIN",
                "CAMPUS_SCHOOL_ADMIN_NAME", "CAMPUS_SCHOOL_HALLS", "CAMPUS_ADMIN_TOTP_SECRET",
            })

    def test_coolify_guide_is_linked_and_covers_the_required_operations(self):
        guide = (ROOT / "deploy" / "coolify.md").read_text(encoding="utf-8")
        contract = (ROOT / "contracts" / "container-deployment.md").read_text(encoding="utf-8")
        for needle in ("coolify.demo.env.example", "coolify.school.env.example", "smartoa-api",
                       "Host File Mount", "container_api.py config", "CAMPUS_SCHOOL_DB_CA",
                       "/run/secrets/school-db-ca:ro", "CAMPUS_BUILD_REVISION",
                       "scripts/version-check.mjs", "scripts/school-ops.mjs", "Dockerfile.migrate",
                       "Dockerfile.backup", "init.env", "grants.env", "migrate.env", "backup.env",
                       "restore.env", "contracts/ai-gateway.md", "CAMPUS_AI_LEGACY_DEFAULT",
                       "contracts/company-ai-gateway.md", "CAMPUS_COMPANY_AI_URL", "CAMPUS_COMPANY_AI_KEY"):
            self.assertIn(needle, guide)
        self.assertIn("deploy/coolify.md", contract)
        self.assertIn("deploy/coolify.school.env.example", contract)

    def test_build_metadata_and_one_shot_tools_are_wired_and_documented(self):
        api = (ROOT / "deploy" / "Dockerfile.api").read_text(encoding="utf-8")
        web = (ROOT / "deploy" / "Dockerfile.web").read_text(encoding="utf-8")
        nginx = (ROOT / "deploy" / "nginx.conf").read_text(encoding="utf-8")
        template = (ROOT / "deploy" / "school.env.example").read_text(encoding="utf-8")
        contract = (ROOT / "contracts" / "container-deployment.md").read_text(encoding="utf-8")
        guide = (ROOT / "deploy" / "coolify.md").read_text(encoding="utf-8")
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("ARG CAMPUS_BUILD_REVISION", api)
        self.assertIn("CAMPUS_BUILD_REVISION=${CAMPUS_BUILD_REVISION}", api)
        self.assertIn("ARG CAMPUS_BUILD_REVISION", web)
        self.assertIn("CAMPUS_BUILD_REVISION", template)
        self.assertIn("version.json", nginx)
        self.assertIn("no-cache", nginx)
        for needle in ("CAMPUS_BUILD_REVISION", "scripts/version-check.mjs", "scripts/school-ops.mjs",
                       "init.env", "restore.env"):
            self.assertIn(needle, contract)
        self.assertIn("deploy/coolify.md", readme)
        self.assertIn("构建参数", guide)

    def test_ai_gateway_documents_all_slots_and_web_publish_policy(self):
        doc = (ROOT / "contracts" / "ai-gateway.md").read_text(encoding="utf-8")
        for name in ("ai-gateway.md", "model-center.md", "model-quality.md"):
            text = (ROOT / "contracts" / name).read_text(encoding="utf-8")
            self.assertIn("company-ai-gateway.md", text)
            self.assertIn("学校", text)
            self.assertIn("本地开发", text)
        for slot in ("", "_A", "_B", "_C"):
            for suffix in ("_BASE_URL", "_API_KEY", "_CHAT_MODEL", "_MODELS"):
                self.assertIn("CAMPUS_AI" + slot + suffix, doc)
        for variable in (
            "CAMPUS_AI_ENABLED", "CAMPUS_AI_SCENES", "CAMPUS_AI_TIMEOUT_SECONDS",
            "CAMPUS_AI_MAX_CONCURRENCY", "CAMPUS_AI_REQUESTS_PER_MINUTE", "CAMPUS_AI_LEGACY_DEFAULT",
        ):
            self.assertIn(variable, doc)
        for phrase in ("Web 发布策略", "首次发布策略之前", "新安装不会因为",
                       "CAMPUS_AI_LEGACY_DEFAULT=1", "model-center.md"):
            self.assertIn(phrase, doc)
