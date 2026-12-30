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


def require(condition, message):
    if not condition:
        raise SystemExit("Container configuration rejected: " + message)


def configure(env, args):
    mode = env.get("CAMPUS_ENV")
    require(mode in ("school", "demo"), "select CAMPUS_ENV=demo or school")
    require(not args or (mode == "school" and args == ["--initialize-school"]), "invalid task")
    require(env.get("SPRING_PROFILES_ACTIVE", mode) == mode, "profile mismatch")
    require(not any(k.startswith("SPRING_DATASOURCE_") or k in (
        "SPRING_APPLICATION_JSON", "SPRING_SQL_INIT_MODE", "SPRING_PROFILES_INCLUDE",
        "JDK_JAVA_OPTIONS", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS"
    ) for k in env), "remove legacy overrides")
    env.update(CAMPUS_CONTAINER="true", SPRING_PROFILES_ACTIVE=mode,
               SERVER_ADDRESS="0.0.0.0", SERVER_PORT="8080")
    env.setdefault("CAMPUS_OCR_MAX_CONCURRENCY", "1" if mode == "demo" else "2")
    require(env["CAMPUS_OCR_MAX_CONCURRENCY"] in ("1", "2", "3", "4", "5"), "invalid OCR limit")
    if mode == "demo":
        require(not any(k.startswith(("CAMPUS_SCHOOL_", "CAMPUS_WECHAT_", "CAMPUS_OFFICIAL_",
                                      "CAMPUS_AI_", "CAMPUS_ADMIN_TOTP_")) for k in env), "demo credential boundary")
        require(env.get("CAMPUS_MYSQL_PASSWORD") and env.get("CAMPUS_DEMO_DB_HOST"), "demo database")
        env.setdefault("CAMPUS_DEMO_DB_PORT", "3306")
    else:
        require(not any(k.startswith(("CAMPUS_DEMO_", "CAMPUS_SCHOOL_MIGRATION_", "CAMPUS_SCHOOL_BACKUP_",
                                      "CAMPUS_SCHOOL_DB_ADMIN_", "CAMPUS_MYSQL_")) for k in env),
                "school service cannot hold operator credentials")
        require(bool(args) == ("CAMPUS_SCHOOL_INITIAL_PASSWORD" in env), "check initialization secret")
        require(env.get("CAMPUS_SCHOOL_DB_HOST"), "school database")
        env.setdefault("CAMPUS_SCHOOL_DB_PORT", "3306")
        ca = env.get("CAMPUS_SCHOOL_DB_CA")
        require(ca or env["CAMPUS_SCHOOL_DB_HOST"] == "127.0.0.1" or
                env.get("CAMPUS_ALLOW_TEST_DB_TLS") == "1", "remote MySQL requires a trusted CA")
        require(not args or "CAMPUS_ADMIN_TOTP_SECRET" not in env, "remove admin factor from initialization")
        tls = "VERIFY_IDENTITY" if ca else "REQUIRED"
        require(env.setdefault("CAMPUS_SCHOOL_DB_TLS", tls) == tls, "check MySQL CA and TLS mode")
        if ca:
            require(Path(ca).is_absolute() and Path(ca).is_file(), "missing MySQL CA")
    host = env.get("CAMPUS_RISK_HOST", "127.0.0.1")
    require(host == "127.0.0.1" or re.fullmatch(r"[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", host),
            "risk service alias")
    port = env.get("CAMPUS_RISK_PORT", "8010")
    require(re.fullmatch("[1-9][0-9]{0,4}", port) and int(port) <= 65535, "risk port")
    options = env.pop("JAVA_OPTS", "-Xmx512m -XX:MaxMetaspaceSize=192m").split()
    require(all(re.fullmatch(r"(-Xms|-Xmx|-XX:MaxMetaspaceSize=)[0-9]+[mMgG]", opt)
                for opt in options), "only JVM memory sizes allowed in JAVA_OPTS")
    return host, port, options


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
    try:
        sys.exit(health() if sys.argv[1:] == ["health"] else serve(sys.argv[1:]))
    except Exception:
        sys.exit("event=runtime_alert code=container_check_failed")
