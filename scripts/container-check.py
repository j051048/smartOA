"""Verify rendered Compose boundaries. --live additionally runs a disposable local Docker rehearsal."""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import time
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
PROJECT = "campusqa" + secrets.token_hex(6)
NETWORK = PROJECT + "-db"
DATABASE = PROJECT + "-mysql"


def fixture():
    # No inherited application settings, external contexts, Docker hosts or Compose project names.
    env = {k: v for k, v in os.environ.items()
           if k.upper() in {"PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG"}}
    env.update(CAMPUS_SCHOOL_CODE="containertest", CAMPUS_DB_NETWORK=NETWORK,
               CAMPUS_SCHOOL_DB_HOST="private-db", CAMPUS_SCHOOL_DB_ACCOUNT_HOST="%",
               CAMPUS_SCHOOL_DB_USER="school_api", CAMPUS_SCHOOL_DB_ADMIN_USER="root",
               CAMPUS_SCHOOL_MIGRATION_USER="school_migrate", CAMPUS_SCHOOL_BACKUP_USER="school_read",
               CAMPUS_SCHOOL_NAME="隔离验收学校", CAMPUS_SCHOOL_ADMIN="school_admin",
               CAMPUS_SCHOOL_ADMIN_NAME="验收配置员", CAMPUS_RESTORE_ID="fresh",
               CAMPUS_DEMO_NETWORK=PROJECT + "-demo", CAMPUS_DEMO_DB_HOST="demo-db", CAMPUS_WEB_PORT="0",
               CAMPUS_LICENSE_PUBLIC_KEY_FILE=str(ROOT / "deploy/license-plan.example.json"),
               CAMPUS_DB_CA_FILE=str(ROOT / "deploy/nginx.conf"))  # config-only stand-ins, never mounted
    for key in ("DB_ADMIN_PASSWORD", "DB_PASSWORD", "MIGRATION_PASSWORD", "BACKUP_PASSWORD", "INITIAL_PASSWORD"):
        env["CAMPUS_SCHOOL_" + key] = secrets.token_hex(24)
    import base64
    env["CAMPUS_SCHOOL_BACKUP_KEY"] = base64.b64encode(secrets.token_bytes(32)).decode()
    env["CAMPUS_ADMIN_TOTP_SECRET"] = base64.b32encode(secrets.token_bytes(20)).decode()
    env["CAMPUS_MYSQL_PASSWORD"] = secrets.token_hex(24)
    env["CAMPUS_COMPANY_AI_URL"] = "https://gateway.example.invalid/gateway/v1"
    env["CAMPUS_COMPANY_AI_KEY"] = "sk_oa_" + secrets.token_urlsafe(32)
    env["CAMPUS_SERVICE_URL"] = "https://remote.example.invalid/service/v1"
    env["CAMPUS_SERVICE_KEY"] = "sk_svc_" + secrets.token_urlsafe(32)
    # Old developer credentials must never reach any rendered service.
    for prefix in ("", "A_", "B_", "C_"):
        env["CAMPUS_AI_" + prefix + "API_KEY"] = secrets.token_hex(24)
    return env


def config(compose):
    def load(*files):
        return json.loads(compose(*files, args=["--profile", "*", "config", "--format", "json"]))["services"]
    for school, tls in [(load("school"), "REQUIRED"), (load("school", "ca"), "VERIFY_IDENTITY")]:
        expected = {"api": {"DB"}, "initialize": {"DB", "INITIAL"}, "grants": {"DB", "DB_ADMIN", "MIGRATION", "BACKUP"},
                    "migrate": {"MIGRATION"}, "backup": {"BACKUP"}, "web": set()}
        assert set(school) == set(expected)
        for service, roles in expected.items():
            env = school[service].get("environment", {})
            assert {k for k in env if k.endswith("_PASSWORD")} == {"CAMPUS_SCHOOL_" + role + "_PASSWORD" for role in roles}
            assert ("CAMPUS_ADMIN_TOTP_SECRET" in env) == (service == "api")
            if service != "web":
                assert env["CAMPUS_ALLOW_TEST_DB_TLS"] == "0"
            assert ("CAMPUS_SCHOOL_BACKUP_KEY" in env) == (service == "backup")
            for key in ("CAMPUS_COMPANY_AI_URL", "CAMPUS_COMPANY_AI_KEY", "CAMPUS_SERVICE_URL", "CAMPUS_SERVICE_KEY"):
                assert (key in env and bool(env[key])) if service == "api" else key not in env
            assert not any(k.startswith("CAMPUS_AI_") and k.endswith(("API_KEY", "BASE_URL", "CHAT_MODEL", "MODELS"))
                           for k in env)
            if service != "web":
                assert not school[service].get("ports")
                assert env["CAMPUS_SCHOOL_DB_TLS"] == tls
                assert ("CAMPUS_SCHOOL_DB_CA" in env) == (tls == "VERIFY_IDENTITY")
        assert school["web"]["ports"][0]["host_ip"] == "127.0.0.1"
        assert "smartoa-api" in school["api"]["networks"]["frontend"]["aliases"]
        assert school["api"]["environment"]["CAMPUS_ENV"] == "school"
        assert school["api"]["environment"]["CAMPUS_AI_ENABLED"] == "0"
        assert all(school[k]["profiles"] == ["jobs"] for k in ("grants", "initialize", "migrate"))
        assert "CAMPUS_LICENSE_PUBLIC_KEY_FILE" not in school["api"]["environment"]
    licensed = load("school", "ca", "license")
    for role, service in licensed.items():
        env = service.get("environment", {})
        files = {s["source"] for s in service.get("secrets", [])}
        assert ("campus-license-public" in files) == (role == "api")
        assert ("CAMPUS_LICENSE_PUBLIC_KEY_FILE" in env) == (role == "api")
        assert ("CAMPUS_COMPANY_AI_KEY" in env) == (role == "api")
        assert ("CAMPUS_SERVICE_KEY" in env) == (role == "api")
        if role == "api":
            assert env["CAMPUS_LICENSE_PUBLIC_KEY_FILE"] == "/run/secrets/campus-license-public"
        if role != "web":
            assert "school-db-ca" in files and env["CAMPUS_SCHOOL_DB_TLS"] == "VERIFY_IDENTITY"
    restore = load("restore")["restore"]
    assert restore["network_mode"] == "none"
    assert not any(k.startswith("CAMPUS_SCHOOL_DB") for k in restore["environment"])
    assert {v["target"]: v.get("read_only", False) for v in restore["volumes"]} == {"/backups": True, "/recovery": False}
    demo = load("demo")["api"]["environment"]
    assert demo["CAMPUS_ENV"] == "demo" and not any(k.startswith("CAMPUS_SCHOOL") for k in demo)
    assert not any(k.startswith(("CAMPUS_AI_", "CAMPUS_COMPANY_AI_", "CAMPUS_SERVICE_"))
                   for e in (demo, restore["environment"]) for k in e)
    print("PASS compose school, private CA, license key isolation, demo, job credentials, model isolation, restore isolation")


def certificates(folder):
    """Disposable CA + DNS-only leaf. Never mount signer private keys in a container."""
    def openssl(*args):
        subprocess.run(["openssl", *args], check=True, cwd=folder, timeout=30,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    mounts = folder / "tls"
    mounts.mkdir()
    for name in ("issuer", "untrusted"):
        openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=" + name,
                "-addext", "basicConstraints=critical,CA:TRUE",
                "-keyout", name + ".key", "-out", "tls/" + name + ".crt")
    openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=private-db",
            "-keyout", "tls/server.key", "-out", "server.csr")
    (folder / "extensions").write_text("subjectAltName=DNS:private-db\nextendedKeyUsage=serverAuth\n")
    openssl("x509", "-req", "-in", "server.csr", "-CA", "tls/issuer.crt", "-CAkey", "issuer.key",
            "-CAcreateserial", "-days", "2", "-extfile", "extensions", "-out", "tls/server.crt")
    # The parent is a private 0700 temp folder. MySQL uses a different UID in the test container.
    mounts.chmod(0o755)
    for file in mounts.iterdir():
        file.chmod(0o444)
    return mounts


def run_live(compose, execute, env, tls, journey):
    def docker(*args, **kwargs):
        return execute(["docker", "--context", "default", *args], **kwargs)

    def school(*args, **kwargs):
        return compose("school", "ca", args=list(args), **kwargs)

    def job(*args, **kwargs):
        return school("run", "--rm", "--no-deps", "-T", *args, **kwargs)

    # Test MFA separately in the Windows rehearsal. Use a fresh school for the browser pass.
    env.pop("CAMPUS_ADMIN_TOTP_SECRET")
    env["CAMPUS_DB_CA_FILE"] = str(tls / "issuer.crt")
    docker("info")
    school("--profile", "*", "build", "api", "web", "migrate", "backup", verbose=True)
    for service in ("api", "web", "migrate", "backup"):
        image = docker("image", "inspect", "--format", "{{.Id}}", PROJECT + "-" + service + ":local").strip()
        assert image.startswith("sha256:") and len(image) == 71
        print("RC image", service, image, flush=True)
    # Never use an existing DB, a shared network, a fixed host port or host volume.
    docker("network", "create", "--internal", NETWORK)
    try:
        env.update(MYSQL_DATABASE="campus_containertest", MYSQL_ROOT_HOST="%",
                   MYSQL_ROOT_PASSWORD=env["CAMPUS_SCHOOL_DB_ADMIN_PASSWORD"])
        docker("run", "--rm", "-d", "--name", DATABASE, "--network", NETWORK, "--network-alias", "private-db",
               "--network-alias", "wrong-db", "--mount", f"type=bind,src={tls},dst=/tls,readonly",
               "-e", "MYSQL_DATABASE", "-e", "MYSQL_ROOT_PASSWORD", "-e", "MYSQL_ROOT_HOST",
               "--health-cmd=mysqladmin ping --protocol=tcp --silent", "--health-interval=3s",
               "--health-start-period=90s", "mysql:8.4", "--require-secure-transport=ON",
               "--ssl-ca=/tls/issuer.crt", "--ssl-cert=/tls/server.crt", "--ssl-key=/tls/server.key")
        for _ in range(60):
            if docker("inspect", "-f", "{{.State.Health.Status}}", DATABASE).strip() == "healthy":
                break
            time.sleep(2)
        else:
            raise RuntimeError("isolated database failed readiness")
        env["MYSQL_PWD"] = env["MYSQL_ROOT_PASSWORD"]
        for host, issuer, accepted in [("private-db", "issuer", True), ("wrong-db", "issuer", False),
                                       ("private-db", "untrusted", False)]:
            docker("exec", "-e", "MYSQL_PWD", DATABASE, "mysql", "--no-defaults", "--protocol=tcp", "-uroot",
                   "--host=" + host, "--ssl-mode=VERIFY_IDENTITY", "--ssl-ca=/tls/" + issuer + ".crt",
                   "-e", "SELECT 1", tls_error=not accepted)
        del env["MYSQL_PWD"]
        print("PASS valid CA and rejection of wrong DNS name and unknown CA")
        job("grants", "prepare")
        job("migrate", "plan")
        job("migrate", "apply")
        job("migrate", "check")
        job("grants", "activate")
        job("grants", "audit")
        job("initialize", "--initialize-school")
        print("PASS isolated accounts, migration, initialization")
        school("--profile", "ops", "up", "-d", "--no-build", "--wait", "--wait-timeout", "300")
        admin = secrets.token_hex(24)
        school("exec", "-T", "api", "python3", "-B", "-c", PROBE,
               data=json.dumps([env["CAMPUS_SCHOOL_INITIAL_PASSWORD"], admin]))
        if journey:
            address = school("port", "web", "80").strip()
            execute(["node", "scripts/container-journey.mjs"], verbose=True,
                    data=json.dumps(dict(address=address, admin=admin)))
        print("PASS proxy, login, service health, queues, offline Paddle inference")
        result = json.loads(job("backup", "backup"))
        baseline = json.loads((ROOT / "version-baseline.json").read_text(encoding="utf-8"))["database"]
        # A successful backup from an older image is not proof of a complete upgrade.
        assert result["counts"]["migrationVersion"] == baseline["version"]
        assert result["counts"]["objects"] == baseline["tables"] + baseline["views"] + 1
        print("PASS migration", baseline["version"], "objects", result["counts"]["objects"], flush=True)
        if journey:
            assert result["counts"]["evidenceRecords"] == 1 and result["counts"]["evidenceParts"] >= 3
        saved = json.loads(job("backup", "verify", result["id"]))
        assert saved["hash"] == result["hash"]
        restored = json.loads(compose("restore", args=["run", "--rm", "-T", "restore", "restore", result["id"]]))
        assert restored["hash"] == result["hash"] and restored["counts"] == result["counts"]
        print("PASS automatic backup health, encrypted read-back and isolated recovery")
    finally:
        # The names all belong to this invocation's random project. Never prune global resources.
        school("--profile", "*", "down", "--volumes", check=False)
        docker("rm", "-f", "-v", DATABASE, check=False)
        docker("network", "rm", NETWORK, check=False)
        docker("volume", "rm", PROJECT + "-recovery-fresh", check=False)
        for service in ("api", "web", "backup", "migrate"):
            docker("image", "rm", PROJECT + "-" + service + ":local", check=False)


PROBE = """
import io, json, sys, urllib.request as http
from PIL import Image, ImageDraw
from services.risk.recognize import recognize_bytes
def call(path, body=None, token=None):
    headers={'Content-Type':'application/json'}
    if token: headers['Authorization']='Bearer '+token
    req=http.Request('http://web/api/v1/'+path, json.dumps(body).encode() if body else None, headers)
    with http.urlopen(req,timeout=15) as res: return json.load(res)
status=call('status')
assert status['mode']=='school' and not status['rulesReady']
password, new = json.load(sys.stdin)
credentials=dict(username='school_admin',password=password)
assert call('auth/login',credentials)=={'passwordChangeRequired': True}
token=call('auth/login',dict(credentials,newPassword=new))['token']
health=call('admin/runtime-health',token=token)
assert health['status']=='ok' and len(health['queues'])==4
quality=call('admin/models/quality',token=token)
assert quality['dataset']['digest'] and len(quality['dataset']['samples'])>=8 and not quality['runs']
img=Image.new('RGB',(640,128),'white')
ImageDraw.Draw(img).text((20,24),'TOTAL 12345',fill='black',font_size=48)
buf=io.BytesIO()
img.save(buf,format='PNG')
assert '12345' in json.dumps(recognize_bytes(buf.getvalue())['pages'])
"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--compose", help="standalone docker-compose for offline config only")
    parser.add_argument("--live", action="store_true", help="build and run disposable fixtures in local Docker")
    parser.add_argument("--journey", action="store_true", help="also run Chromium first-school acceptance with --live")
    args = parser.parse_args()
    if not __debug__ or (args.live and args.compose) or (args.journey and not args.live):
        parser.error("use standard Python and the local Docker CLI for live checks")
    env = fixture()

    def execute(cmd, data=None, check=True, verbose=False, tls_error=False):
        result = subprocess.run(cmd, cwd=ROOT, env=env, text=True, encoding="utf8", input=data,
                                stdout=None if verbose else subprocess.PIPE, stderr=None if verbose else subprocess.PIPE)
        if tls_error:
            assert result.returncode and "ERROR 2026" in result.stderr, "Expected a MySQL TLS rejection"
            return
        if check and result.returncode:
            # Never echo environment, config, input or application responses.
            raise SystemExit("Container gate failed: " + " ".join(cmd[:10]) + " (exit " + str(result.returncode) + ")")
        return result.stdout

    def compose(*files, args, **kwargs):
        cmd = [cli.compose] if cli.compose else ["docker", "--context", "default", "compose"]
        cmd += ["--env-file", os.devnull, "-p", PROJECT]
        for name in files:
            cmd += ["-f", "deploy/compose." + name + ".yml"]
        return execute(cmd + args, **kwargs)

    cli = args
    config(compose)
    if args.live:
        with TemporaryDirectory(prefix="campus-rc1-") as folder:
            run_live(compose, execute, env, certificates(Path(folder)), args.journey)


if __name__ == "__main__":
    main()
