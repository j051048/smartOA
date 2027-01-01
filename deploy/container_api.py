"""Container PID 1. Only the Java process gets the school's runtime credentials."""
import json
import os
from pathlib import Path
import re
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from urllib.request import build_opener, ProxyHandler
from urllib.parse import urlsplit


ERROR_MARKER = "DEPLOY_CONFIG_ERROR: "
WARNING_MARKER = "DEPLOY_CONFIG_WARNING: "
# CLIENT_LONG_PASSWORD | CLIENT_LONG_FLAG | CLIENT_PROTOCOL_41 | CLIENT_SSL |
# CLIENT_TRANSACTIONS | CLIENT_SECURE_CONNECTION | CLIENT_PLUGIN_AUTH
MYSQL_SSL_REQUEST = (0x1 | 0x4 | 0x200 | 0x800 | 0x2000 | 0x8000 | 0x80000).to_bytes(4, "little") + (16 * 1024 * 1024).to_bytes(4, "little") + b"\x2d" + bytes(23)


class DatabaseProbeError(RuntimeError):
    """A database preflight failed; the message never contains credentials."""


def legacy_tls_notice(env):
    """Explain the one supported old spelling instead of rejecting a previous template."""
    if (env.get("CAMPUS_ENV") == "school" and env.get("CAMPUS_SCHOOL_DB_CA")
            and env.get("CAMPUS_SCHOOL_DB_TLS") == "REQUIRED"):
        return (WARNING_MARKER + "CAMPUS_SCHOOL_DB_TLS: legacy REQUIRED with "
                "CAMPUS_SCHOOL_DB_CA is upgraded to VERIFY_IDENTITY; remove the legacy variable")
    return None


def _recv_exact(stream, size):
    chunks = bytearray()
    while len(chunks) < size:
        chunk = stream.recv(size - len(chunks))
        if not chunk:
            raise DatabaseProbeError("MySQL closed the connection during the TLS handshake")
        chunks.extend(chunk)
    return bytes(chunks)


def _mysql_handshake(stream):
    header = _recv_exact(stream, 4)
    length = int.from_bytes(header[:3], "little")
    if header[3] != 0 or length < 20 or length > 1024 * 1024:
        raise DatabaseProbeError("the configured endpoint did not return a MySQL handshake")
    payload = _recv_exact(stream, length)
    if payload[0] != 10:
        raise DatabaseProbeError("the configured endpoint returned an unsupported MySQL handshake")


def probe_database(env, timeout=3.0):
    """Perform a real MySQL TLS handshake without sending credentials.

    With a school CA this verifies the certificate chain and hostname (SAN)
    using Python's standard TLS implementation. Without a CA the connection is
    still encrypted, matching REQUIRED mode used by disposable/local databases.
    """
    mode = env.get("CAMPUS_ENV")
    if mode == "school":
        host = env.get("CAMPUS_SCHOOL_DB_HOST")
        port = int(env.get("CAMPUS_SCHOOL_DB_PORT", "3306"))
        ca = env.get("CAMPUS_SCHOOL_DB_CA")
    elif mode == "demo":
        host = env.get("CAMPUS_DEMO_DB_HOST")
        port = int(env.get("CAMPUS_DEMO_DB_PORT", "3306"))
        ca = None
    else:
        raise DatabaseProbeError("set CAMPUS_ENV to demo or school before probing")
    verify = bool(ca)
    try:
        raw = socket.create_connection((host, port), timeout=timeout)
    except OSError as error:
        raise DatabaseProbeError(
            "cannot reach the configured MySQL host and port within the probe timeout ("
            + type(error).__name__ + "); check the database host, port and network") from None
    try:
        raw.settimeout(timeout)
        _mysql_handshake(raw)
        # MySQL requires SSLRequest in clear text, followed by the TLS ClientHello.
        raw.sendall(len(MYSQL_SSL_REQUEST).to_bytes(3, "little") + b"\x01" + MYSQL_SSL_REQUEST)
        if verify:
            try:
                context = ssl.create_default_context(cafile=ca)
            except (ssl.SSLError, OSError) as error:
                raise DatabaseProbeError(
                    "CAMPUS_SCHOOL_DB_CA could not be loaded as a trusted CA file ("
                    + type(error).__name__ + "); check the mounted CA file") from None
            # Some school/private CAs omit the optional keyUsage extension that
            # OpenSSL 3's extra-strict mode requires. Keep normal chain, expiry
            # and hostname verification, which is what MySQL clients enforce.
            if hasattr(ssl, "VERIFY_X509_STRICT"):
                context.verify_flags &= ~ssl.VERIFY_X509_STRICT
        else:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
        try:
            with context.wrap_socket(raw, server_hostname=host if verify else None):
                return {"host": host, "port": port, "tls": "VERIFY_IDENTITY" if verify else "REQUIRED"}
        except ssl.SSLCertVerificationError as error:
            raise DatabaseProbeError(
                "TLS certificate verification failed for the configured MySQL host; "
                "check that CAMPUS_SCHOOL_DB_CA is the right CA and that the server "
                "certificate SAN covers CAMPUS_SCHOOL_DB_HOST (" + (error.verify_message or "certificate rejected") + ")") from None
        except (ssl.SSLError, OSError) as error:
            raise DatabaseProbeError(
                "MySQL TLS handshake failed (" + type(error).__name__
                + "); check that the server requires or supports TLS and that the CA matches it") from None
    except DatabaseProbeError:
        raise
    except OSError as error:
        raise DatabaseProbeError(
            "MySQL handshake failed within the probe timeout (" + type(error).__name__
            + "); check the database host, port and network") from None
    finally:
        raw.close()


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


def valid_gateway_url(value, path="gateway/v1"):
    if len(value) > 512 or not re.fullmatch(r"https://[a-zA-Z0-9.:\[\]-]+/" + re.escape(path) + "/?", value):
        return False
    try:
        url = urlsplit(value)
        if not url.hostname or url.netloc.endswith(":") or url.port == 0:
            return False
        if ":" in url.hostname:
            return bool(re.fullmatch(r"\[[0-9a-fA-F:.]+\](:[0-9]+)?", url.netloc))
        return len(url.hostname) <= 253 and all(
            re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", part)
            for part in url.hostname.split("."))
    except ValueError:
        return False


def check_school_service(env, initializing, reject):
    keys = {k for k in env if k.startswith("CAMPUS_SERVICE_")}
    if not keys:
        return
    for key in sorted(keys):
        if initializing or key not in {"CAMPUS_SERVICE_URL", "CAMPUS_SERVICE_KEY"}:
            reject(key, "only dedicated service credentials are allowed on the running school API")
    if not valid_gateway_url(env.get("CAMPUS_SERVICE_URL") or "", "service/v1"):
        reject("CAMPUS_SERVICE_URL", "use the HTTPS customer service root ending in /service/v1")
    if not re.fullmatch(r"sk_svc_[A-Za-z0-9_-]{43}", env.get("CAMPUS_SERVICE_KEY") or ""):
        reject("CAMPUS_SERVICE_KEY", "inject the company-issued customer service key for this school")


def check_school_ai(env, initializing, reject):
    limits = {"CAMPUS_AI_TIMEOUT_SECONDS": 120, "CAMPUS_AI_MAX_CONCURRENCY": 8,
              "CAMPUS_AI_REQUESTS_PER_MINUTE": 600}
    controls = {"CAMPUS_AI_ENABLED", "CAMPUS_AI_SCENES", "CAMPUS_COMPANY_AI_URL",
                "CAMPUS_COMPANY_AI_KEY", *limits}
    for key in sorted(k for k in env if k.startswith(("CAMPUS_AI_", "CAMPUS_COMPANY_AI_"))):
        if key == "CAMPUS_AI_LEGACY_DEFAULT" and env[key] == "0":
            continue  # inert compatibility with old templates
        if key not in controls:
            reject(key, "remove development provider settings from school deployments")
        elif initializing and key.startswith("CAMPUS_COMPANY_AI_"):
            reject(key, "only the steady-state school API receives company gateway settings")
    enabled = env.get("CAMPUS_AI_ENABLED", "0")
    if enabled not in ("0", "1") or (initializing and enabled == "1"):
        reject("CAMPUS_AI_ENABLED", "set 0 or use 1 only for the steady-state school API")
    if initializing or enabled != "1":
        return
    if not valid_gateway_url(env.get("CAMPUS_COMPANY_AI_URL") or ""):
        reject("CAMPUS_COMPANY_AI_URL", "use the HTTPS company gateway root ending in /gateway/v1")
    if not re.fullmatch(r"sk_oa_[A-Za-z0-9_-]{43}", env.get("CAMPUS_COMPANY_AI_KEY") or ""):
        reject("CAMPUS_COMPANY_AI_KEY", "inject the dedicated company-issued key for this school")
    for key, maximum in limits.items():
        if key in env and (not re.fullmatch(r"[1-9][0-9]{0,2}", env[key]) or int(env[key]) > maximum):
            reject(key, f"set an integer from 1 to {maximum}")
    if "CAMPUS_AI_SCENES" in env:
        scenes = env["CAMPUS_AI_SCENES"].split(",")
        if not set(scenes) <= {"guide", "voucher", "contract", "supplement"} or len(set(scenes)) != len(scenes):
            reject("CAMPUS_AI_SCENES", "use distinct scene codes separated by commas")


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
    if env.get("CAMPUS_OCR_REUSE_MODEL", "true") not in ("true", "false"):
        reject("CAMPUS_OCR_REUSE_MODEL", "set true or false")

    if mode == "demo":
        for key in sorted(k for k in env if k.startswith((
                "CAMPUS_SCHOOL_", "CAMPUS_WECHAT_", "CAMPUS_OFFICIAL_", "CAMPUS_AI_",
                "CAMPUS_COMPANY_AI_", "CAMPUS_SERVICE_", "CAMPUS_ADMIN_TOTP_"))):
            reject(key, "not allowed in demo; remove school, WeChat, official, AI or admin-factor settings")
        for key in ("CAMPUS_MYSQL_PASSWORD", "CAMPUS_DEMO_DB_HOST"):
            if not str(env.get(key) or "").strip():
                reject(key, "required for demo")
        if "CAMPUS_DEMO_DB_PORT" in env and not valid_port(env.get("CAMPUS_DEMO_DB_PORT")):
            reject("CAMPUS_DEMO_DB_PORT", "set an integer from 1 to 65535")
    elif mode == "school":
        check_school_ai(env, bool(args), reject)
        check_school_service(env, bool(args), reject)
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
        supplied_tls = env.get("CAMPUS_SCHOOL_DB_TLS")
        if supplied_tls is not None and supplied_tls != tls and not (ca and supplied_tls == "REQUIRED"):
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
    env.setdefault("CAMPUS_OCR_REUSE_MODEL", "true")
    env.setdefault("CAMPUS_OCR_MAX_CONCURRENCY", "1" if mode == "demo" else "2")
    if mode == "demo":
        env.setdefault("CAMPUS_DEMO_DB_PORT", "3306")
    else:
        env.pop("CAMPUS_AI_LEGACY_DEFAULT", None)
        if env.get("CAMPUS_AI_ENABLED") != "1":
            env.pop("CAMPUS_COMPANY_AI_URL", None)
            env.pop("CAMPUS_COMPANY_AI_KEY", None)
        env.setdefault("CAMPUS_SCHOOL_DB_PORT", "3306")
        env["CAMPUS_SCHOOL_DB_TLS"] = "VERIFY_IDENTITY" if env.get("CAMPUS_SCHOOL_DB_CA") else "REQUIRED"
        if not args:
            env.pop("CAMPUS_SCHOOL_INITIAL_PASSWORD", None)
    env.pop("JAVA_OPTS", None)
    return host, port, options


def config_command(args):
    """Validate the container environment; --probe-db additionally checks real MySQL TLS."""
    env = dict(os.environ)
    notice = legacy_tls_notice(env)
    probe = "--probe-db" in args
    if args.count("--probe-db") > 1:
        print(ERROR_MARKER + "CONTAINER_TASK: --probe-db may be used once", file=sys.stderr)
        return 1
    task_args = [value for value in args if value != "--probe-db"]
    try:
        configure(env, task_args)
    except ConfigurationRejected as failure:
        print("\n".join(error_lines(failure.issues)), file=sys.stderr)
        return 1
    if notice:
        print(notice, file=sys.stderr)
    task = "initialize-school" if task_args else "serve"
    print(f"DEPLOY_CONFIG_OK: mode={env['CAMPUS_ENV']} task={task}")
    if probe:
        try:
            target = probe_database(env)
        except DatabaseProbeError as failure:
            print("DEPLOY_PROBE_ERROR: " + str(failure), file=sys.stderr)
            return 1
        print(f"DEPLOY_PROBE_OK: tls={target['tls']} host={target['host']} port={target['port']}")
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
    notice = legacy_tls_notice(env)
    host, port, options = configure(env, args)
    if notice:
        print(notice, file=sys.stderr)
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
