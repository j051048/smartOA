"""Container PID 1. Only the Java process gets the school's runtime credentials."""
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time
from urllib.request import build_opener, ProxyHandler


ERROR_MARKER = "DEPLOY_CONFIG_ERROR: "


class ConfigurationRejected(SystemExit):
    """All configuration problems found in one pass, without echoing secret values."""

    def __init__(self, issues):
        self.issues = tuple(issues)
        super().__init__("Container configuration rejected:\n" + "\n".join(
            ERROR_MARKER + key + ": " + reason for key, reason in self.issues))


def error_lines(issues):
    return [ERROR_MARKER + key + ": " + reason for key, reason in issues]


def valid_port(value):
    return bool(re.fullmatch(r"[1-9][0-9]{0,4}", value or "")) and int(value) <= 65535


def configure(env, args):
    issues = []

    def reject(key, reason):
        issues.append((key, reason))

    mode = env.get("CAMPUS_ENV")
    known_mode = mode in ("school", "demo")
    if not known_mode:
        reject("CAMPUS_ENV", "set the deployment mode to demo or school")
    if args and not (mode == "school" and args == ["--initialize-school"]):
        reject("CONTAINER_TASK", "only school initialization accepts --initialize-school")
    profile = env.get("SPRING_PROFILES_ACTIVE")
    if known_mode and profile is not None and profile != mode:
        reject("SPRING_PROFILES_ACTIVE", "remove it or set it equal to CAMPUS_ENV=" + mode)
    elif not known_mode and profile not in (None, "demo", "school"):
        reject("SPRING_PROFILES_ACTIVE", "remove it or set it to demo or school")
    revision = str(env.get("CAMPUS_BUILD_REVISION") or "").strip()
    if revision and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", revision):
        reject("CAMPUS_BUILD_REVISION", "use a commit SHA or immutable release tag, or leave it empty")
    legacy_prefixes = ("SPRING_DATASOURCE_",)
    legacy_names = (
        "SPRING_APPLICATION_JSON", "SPRING_SQL_INIT_MODE", "SPRING_PROFILES_INCLUDE",
        "JDK_JAVA_OPTIONS", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS"
    )
    for key in sorted(k for k in env if k.startswith(legacy_prefixes) or k in legacy_names):
        reject(key, "remove this legacy Spring/JVM override; use CAMPUS_* deployment variables")

    default_ocr = "1" if mode == "demo" else "2" if mode == "school" else None
    ocr = env.get("CAMPUS_OCR_MAX_CONCURRENCY", default_ocr)
    if ocr is not None and ocr not in ("1", "2", "3", "4", "5"):
        reject("CAMPUS_OCR_MAX_CONCURRENCY", "set an integer from 1 to 5")

    if mode == "demo":
        for key in sorted(k for k in env if k.startswith((
                "CAMPUS_SCHOOL_", "CAMPUS_WECHAT_", "CAMPUS_OFFICIAL_", "CAMPUS_AI_",
                "CAMPUS_ADMIN_TOTP_"))):
            reject(key, "not allowed in demo; remove school, WeChat, official, AI or admin-factor settings")
        for key in ("CAMPUS_MYSQL_PASSWORD", "CAMPUS_DEMO_DB_HOST"):
            if not str(env.get(key) or "").strip():
                reject(key, "required for demo")
        if "CAMPUS_DEMO_DB_PORT" in env and not valid_port(env.get("CAMPUS_DEMO_DB_PORT")):
            reject("CAMPUS_DEMO_DB_PORT", "set an integer from 1 to 65535")
    elif mode == "school":
        legacy_ai = env.get("CAMPUS_AI_LEGACY_DEFAULT")
        if legacy_ai is not None and legacy_ai not in ("0", "1"):
            reject("CAMPUS_AI_LEGACY_DEFAULT", "set 0 (default) or 1 only for an explicit upgrade from 035")
        for key in sorted(k for k in env if k.startswith((
                "CAMPUS_DEMO_", "CAMPUS_SCHOOL_MIGRATION_", "CAMPUS_SCHOOL_BACKUP_",
                "CAMPUS_SCHOOL_DB_ADMIN_", "CAMPUS_MYSQL_"))):
            reject(key, "not allowed in the steady-state school service; provide it only to the matching job")
        initial = env.get("CAMPUS_SCHOOL_INITIAL_PASSWORD")
        has_initial = bool(initial and initial.strip())
        if args:
            if not has_initial:
                reject("CAMPUS_SCHOOL_INITIAL_PASSWORD", "set a non-empty secret for --initialize-school")
        else:
            if has_initial:
                reject("CAMPUS_SCHOOL_INITIAL_PASSWORD", "remove the initialization secret from the steady-state API")
        host = env.get("CAMPUS_SCHOOL_DB_HOST")
        if not str(host or "").strip():
            reject("CAMPUS_SCHOOL_DB_HOST", "required for school")
        if "CAMPUS_SCHOOL_DB_PORT" in env and not valid_port(env.get("CAMPUS_SCHOOL_DB_PORT")):
            reject("CAMPUS_SCHOOL_DB_PORT", "set an integer from 1 to 65535")
        ca = env.get("CAMPUS_SCHOOL_DB_CA")
        if host and str(host).strip() != "127.0.0.1" and not ca and env.get("CAMPUS_ALLOW_TEST_DB_TLS") != "1":
            reject("CAMPUS_SCHOOL_DB_CA", "remote MySQL requires a trusted CA; "
                   "CAMPUS_ALLOW_TEST_DB_TLS=1 is only for disposable tests")
        if args and "CAMPUS_ADMIN_TOTP_SECRET" in env:
            reject("CAMPUS_ADMIN_TOTP_SECRET", "remove the admin second factor from the one-shot initialization")
        tls = "VERIFY_IDENTITY" if ca else "REQUIRED"
        if env.get("CAMPUS_SCHOOL_DB_TLS", tls) != tls:
            reject("CAMPUS_SCHOOL_DB_TLS", "remove it; use VERIFY_IDENTITY when a CA is set, otherwise REQUIRED")
        if ca:
            if not Path(ca).is_absolute():
                reject("CAMPUS_SCHOOL_DB_CA", "must be an absolute path to a readable CA file")
            elif not Path(ca).is_file():
                reject("CAMPUS_SCHOOL_DB_CA", "CA file does not exist or is not a file")
    host = env.get("CAMPUS_RISK_HOST", "127.0.0.1")
    if not (host == "127.0.0.1" or re.fullmatch(r"[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", host)):
        reject("CAMPUS_RISK_HOST", "use 127.0.0.1 or a single internal DNS alias without scheme, path or port")
    port = env.get("CAMPUS_RISK_PORT", "8010")
    if not valid_port(port):
        reject("CAMPUS_RISK_PORT", "set an integer from 1 to 65535")
    options = env.get("JAVA_OPTS", "-Xmx512m -XX:MaxMetaspaceSize=192m").split()
    if not all(re.fullmatch(r"(-Xms|-Xmx|-XX:MaxMetaspaceSize=)[0-9]+[mMgG]", opt) for opt in options):
        reject("JAVA_OPTS", "only JVM memory sizes are allowed: -Xms/-Xmx/-XX:MaxMetaspaceSize")
    if issues:
        raise ConfigurationRejected(issues)

    env.update(CAMPUS_CONTAINER="true", SPRING_PROFILES_ACTIVE=mode,
               SERVER_ADDRESS="0.0.0.0", SERVER_PORT="8080")
    env.setdefault("CAMPUS_OCR_MAX_CONCURRENCY", "1" if mode == "demo" else "2")
    if mode == "demo":
        env.setdefault("CAMPUS_DEMO_DB_PORT", "3306")
    else:
        env.setdefault("CAMPUS_SCHOOL_DB_PORT", "3306")
        env["CAMPUS_SCHOOL_DB_TLS"] = "VERIFY_IDENTITY" if env.get("CAMPUS_SCHOOL_DB_CA") else "REQUIRED"
        if not args:
            env.pop("CAMPUS_SCHOOL_INITIAL_PASSWORD", None)
    env.pop("JAVA_OPTS", None)
    return host, port, options


def config_command(args):
    """Validate the container environment without starting processes or touching external services."""
    env = dict(os.environ)
    try:
        configure(env, args)
    except ConfigurationRejected as failure:
        print("\n".join(error_lines(failure.issues)), file=sys.stderr)
        return 1
    task = "initialize-school" if args else "serve"
    print(f"DEPLOY_CONFIG_OK: mode={env['CAMPUS_ENV']} task={task}")
    return 0


def health():
    # Docker health commands run separately, with the original image environment.
    host, port, _ = configure(dict(os.environ), [])
    http = build_opener(ProxyHandler({}))
    for url in ("http://127.0.0.1:8080/api/v1/status", f"http://{host}:{port}/health"):
        with http.open(url, timeout=3) as response:
            if response.status != 200 or json.loads(response.read(4096)).get("status") != "ok":
                return 1
    return 0


def serve(args):
    env = dict(os.environ)
    host, port, options = configure(env, args)
    limited = {k: env[k] for k in ("HOME", "PATH", "LANG", "PYTHONDONTWRITEBYTECODE",
                                     "PYTHONUNBUFFERED") if k in env}
    stopping = False
    children = []

    def stop(*_):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    with tempfile.TemporaryDirectory(prefix="campus-jvm-") as tmp:
        if ca := env.get("CAMPUS_SCHOOL_DB_CA"):
            # Add public CA to a private copy. Keep the image's trust roots for WeChat.
            import shutil
            store = str(Path(tmp) / "cacerts")
            shutil.copyfile(Path(env["JAVA_HOME"]) / "lib/security/cacerts", store)
            subprocess.run(["keytool", "-importcert", "-noprompt", "-keystore", store, "-alias",
                            "campus-db", "-file", ca, "-storepass", "changeit"], check=True, env=limited)
            options += ["-Djavax.net.ssl.trustStore=" + store, "-Djavax.net.ssl.trustStorePassword=changeit"]
        try:
            if not args and host == "127.0.0.1":
                children.append(subprocess.Popen([sys.executable, "-B", "-m", "uvicorn", "services.risk.app:app",
                                                  "--host", host, "--port", port, "--no-access-log"], env=limited))
            children.append(subprocess.Popen(["java", *options, "-jar", "/app/campus-api.jar", *args], env=env))
            while not stopping:
                for child in children:
                    if child.poll() is not None:
                        if args:
                            return child.returncode
                        service = "api" if child is children[-1] else "risk"
                        print("event=runtime_alert code=process_exit service=" + service, file=sys.stderr)
                        return 1
                time.sleep(0.4)
            return 0
        finally:
            for child in reversed(children):
                if child.poll() is None:
                    child.terminate()
            deadline = time.monotonic() + 25
            for child in children:
                try:
                    child.wait(timeout=max(0, deadline - time.monotonic()))
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


if __name__ == "__main__":
    if sys.argv[1:2] == ["config"]:
        sys.exit(config_command(sys.argv[2:]))
    try:
        sys.exit(health() if sys.argv[1:] == ["health"] else serve(sys.argv[1:]))
    except Exception:
        sys.exit("event=runtime_alert code=container_check_failed")
