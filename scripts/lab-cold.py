"""Run a cold release build in an isolated lab. Build context is a clean commit."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor

ROLES = ("api", "web", "backup", "migrate")

# BuildKit bind mounts are read-only by default. Allow only this fixture from
# the read-only fixture stage, with the non-root command and no extra options.
_FIXTURE = (
    "FROM scratch AS preview\n"
    "COPY --chmod=0444 services/risk/tests/digital_invoice_fixture.py /fixture.py\n"
)
_PREVIEW = (
    "USER campus\n"
    "RUN --mount=type=bind,from=preview,source=/fixture.py,target=/app/preview_check.py \\\n"
    '    python3 -B -c "from preview_check import check_cjk_preview; check_cjk_preview()"\n'
)


def recipe(role, text, regional):
    # --no-cache does not invalidate BuildKit RUN cache mounts. Remove those too.
    # Keep Maven dependency resolution and compilation inside the same disposable stage.
    text = text.removeprefix("# syntax=docker/dockerfile:1\n")
    text = re.sub(r"^RUN --mount=type=cache,target=/root/(?:\.m2|\.cache/pip|\.npm) ", "RUN ", text, flags=re.M)
    # Remove the approved instruction only from the inspection copy. Both the
    # build and its recorded digest must include the PDF rendering probe.
    inspect = text
    if role == "api":
        if text.count("\n" + _FIXTURE) != 1 or text.count("\n" + _PREVIEW) != 1:
            raise ValueError("Review API preview mount before running a cold build")
        inspect = text.replace("\n" + _PREVIEW, "\n", 1)
    if re.search(r"--mount\b|type=(cache|secret)\b", inspect.replace("\\\n", ""), re.I):
        raise ValueError("Review new build mounts before running a cold build")
    if role == "api":
        text = text.replace("RUN mvn -B -ntp dependency:go-offline\n", "")
        text = text.replace("pip install --require-hashes", "pip install --no-cache-dir --require-hashes")
        if regional:
            update = ("sed -i 's|http://deb.debian.org|https://mirrors.ustc.edu.cn|g' "
                      "/etc/apt/sources.list.d/debian.sources && apt-get -o APT::Update::Error-Mode=any update")
            text = text.replace("RUN apt-get update", "RUN " + update)
            # No host JAR, .m2 or toolchain. Install a JDK in the throw-away builder only.
            text = text.replace("FROM maven:3.9-eclipse-temurin-25 AS build",
                                "FROM python:3.11-slim AS build\nRUN " + update +
                                " && apt-get install -y --no-install-recommends maven openjdk-25-jdk-headless")
            settings = ("<settings><mirrors><mirror><id>cn-central</id><mirrorOf>central</mirrorOf>"
                        "<url>https://maven.aliyun.com/repository/public</url></mirror></mirrors></settings>")
            text = text.replace("RUN mvn -B -ntp -DskipTests package",
                                f"RUN echo '{settings}' >/tmp/settings.xml && mvn -s /tmp/settings.xml -B -ntp -DskipTests package")
            text = text.replace("pip install --no-cache-dir", "pip install --index-url https://mirrors.aliyun.com/pypi/simple --extra-index-url https://pypi.org/simple --no-cache-dir")
        required = ["-DskipTests package", "--require-hashes", "python -B scripts/prepare-ocr.py",
                    "COPY --from=build /src/apps/api/target/campus-api.jar", "runtime_probe check"]
        if not all(token in text for token in required):
            raise ValueError("Unexpected API recipe")
    elif role == "web" and regional:
        text = text.replace("npm ci --ignore-scripts", "npm ci --ignore-scripts --no-audit --registry=https://registry.npmmirror.com")
    return text


def invoke(*args):
    return subprocess.check_output(args, text=True, timeout=90).strip()


def build(root, dest, role, project, rev, regional, previous=False):
    dockerfile = recipe(role, (root / "deploy" / ("Dockerfile." + role)).read_text(), regional)
    ref = project + "-" + role + ":" + rev
    flags = [] if previous else ["--no-cache", "--pull"]
    args = ["docker", "build", "--progress=plain", "--provenance=false", *flags,
            "--build-arg", "CAMPUS_BUILD_REVISION=" + rev, "-t", ref, "-f", "-", "."]
    log = dest / (role+".log")
    with log.open("w") as f:
        subprocess.run(args, input=dockerfile, cwd=root, text=True, stdout=f, stderr=subprocess.STDOUT,
                       timeout=3600, check=True)
    info = invoke("docker", "image", "inspect", "--format", "{{.Os}}/{{.Architecture}} {{.Id}}", ref)
    if not re.fullmatch("linux/amd64 sha256:[a-f0-9]{64}", info):
        raise ValueError("Invalid built platform or identity")
    return {"image": info.split()[1], "recipe": hashlib.sha256(dockerfile.encode()).hexdigest(), "flags": flags}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--confirm", required=True, choices=["schooltest"])
    p.add_argument("--regional", action="store_true")
    p.add_argument("--verify", action="store_true")
    p.add_argument("--prior", action="store_true", help="Create the companion build for the rollback rehearsal")
    o = p.parse_args()
    run = os.environ.get("SMARTOA_LAB_RUN", "")
    if os.getenv("WSL_DISTRO_NAME") != "SmartOA-Lab2404" or not re.fullmatch("[a-f0-9]{12}", run):
        p.error("Requires a dedicated WSL release run")
    for k in list(os.environ):
        if k.startswith(("CAMPUS_", "DOCKER_", "COMPOSE_", "BUILDX_", "BUILDKIT_")):
            del os.environ[k]
    if invoke("docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}") != "unix:///var/run/docker.sock":
        p.error("Expected local Docker")
    home = Path("/opt/smartoa-release") / run
    root = home / ("prior" if o.prior else "candidate")
    os.chdir(root)
    version = json.loads(invoke("node", "scripts/release-baseline.mjs", "--clean"))
    out = home / ("warm" if o.prior else "cold")
    project = "school-rc" + run
    if o.verify:
        record = json.loads((out / "build.json").read_text())
        if (record["version"] != version or record["cold"] != (not o.prior)
                or record["regional"] != o.regional or set(record["roles"]) != set(ROLES)):
            raise ValueError("Build metadata mismatch")
        for role in ROLES:
            ref = project + "-" + role + ":" + version["commit"]
            content = recipe(role, (root / "deploy" / ("Dockerfile." + role)).read_text(), o.regional)
            proof = record["roles"][role]
            if (proof["image"] != invoke("docker", "image", "inspect", "--format", "{{.Id}}", ref)
                    or proof["recipe"] != hashlib.sha256(content.encode()).hexdigest()
                    or proof["flags"] != ([] if o.prior else ["--no-cache", "--pull"])):
                raise ValueError("Invalid image, build flags or recipe: " + role)
        print(json.dumps(record))
        return
    out.mkdir(mode=0o700)
    with ThreadPoolExecutor(3) as pool:
        futures = {role:pool.submit(build, root, out, role, project, version["commit"], o.regional, o.prior) for role in ROLES}
        results = {role:f.result() for role,f in futures.items()}
    if version != json.loads(invoke("node", "scripts/release-baseline.mjs", "--clean")):
        raise RuntimeError("Source changed during build")
    record = dict(version=version, regional=o.regional, cold=not o.prior, roles=results)
    (out / "build.json").write_text(json.dumps(record, indent=2)+"\n")
    print(json.dumps(record))


if __name__ == "__main__":
    main()
