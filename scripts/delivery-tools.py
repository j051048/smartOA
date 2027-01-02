"""Verify freshly issued tool ZIPs offline. Never run a customer-provided archive."""
import argparse
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import posixpath
import re
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
SCHOOL = "知行校园-学校安装与运维工具V9.zip"
COMPANY = "知行校园-公司运营中心V9.zip"
SSH = "知行校园-Coolify-SSH-四场景真机试跑包.zip"
# Reuse only the reviewed static examples and instructions from this snapshot.
# All executable company code and console assets must come from the new build.
TEMPLATE_SHA = "74050765b03a6c30e633467382f4000f53bf22c24c443fc159a989a5dbe67b0c"


def rebuild_ssh(dest):
    template = ROOT / "output/公司网关Coolify" / SSH
    if sha256(template.read_bytes()).hexdigest() != TEMPLATE_SHA:
        raise ValueError("SSH template has changed. Review its contents before reusing it.")
    with ZipFile(template) as old, ZipFile(dest / COMPANY) as current:
        files = {p: old.read(p) for p in old.namelist() if not p.startswith("company/") and p != "SHA256SUMS.txt"}
        # Preserve the reduced SSH bundle scope. Replace Vite's versioned names
        # rather than leaving an old JavaScript entry point in the ZIP.
        for name in old.namelist():
            if name.startswith("company/") and not name.startswith("company/apps/web/company/dist/"):
                files[name] = current.read(name.removeprefix("company/"))
        for name in current.namelist():
            if name.startswith("apps/web/company/dist/") or name == "tool-compatibility.json":
                files["company/" + name] = current.read(name)
    files["SHA256SUMS.txt"] = "".join(
        f"{sha256(data).hexdigest()}  {name}\n" for name, data in sorted(files.items())
    ).encode()
    with ZipFile(dest / SSH, "x", ZIP_DEFLATED) as archive:
        for name, data in sorted(files.items()):
            archive.writestr(name, data)


def checked_modules(archive, folder, prefix=""):
    # Only materialize top-level scripts whose bytes match the reviewed checkout.
    # Never use extractall or execute a script supplied by an external ZIP.
    (folder / "scripts").mkdir()
    with ZipFile(archive) as z:
        names = z.namelist()
        if len(names) != len({name.casefold() for name in names}) or z.testzip():
            raise ValueError("Duplicate or corrupt ZIP member")
        for name in names:
            path = PurePosixPath(name)
            if (not path.name or path.is_absolute() or str(path) != name or ".." in path.parts
                    or "\\" in name or ":" in name):
                raise ValueError("Unsafe ZIP member")
        baseline = json.loads((ROOT / "version-baseline.json").read_bytes())
        if json.loads(z.read(prefix + "tool-compatibility.json")) != {
            "format": "campus-tool-compatibility-v1", "schoolRelease": baseline["release"],
            "api": baseline["api"]["version"], "schema": baseline["database"]["version"]
        }:
            raise ValueError("Delivery tool version mismatch")
        if prefix:
            manifest = "".join(f"{sha256(z.read(n)).hexdigest()}  {n}\n" for n in sorted(names)
                               if n != "SHA256SUMS.txt")
            if z.read("SHA256SUMS.txt") != manifest.encode():
                raise ValueError("SSH tool inventory mismatch")
        for name in names:
            if not name.startswith(prefix):
                continue
            path = name.removeprefix(prefix)
            if path.startswith(("scripts/", "apps/web/company/dist/", "deploy/", "contracts/")) or path == "apps/web/src/school-readiness.mjs":
                payload = z.read(name)
                source = ROOT / path
                if source.is_symlink() or source.read_bytes() != payload:
                    raise ValueError("Stale tool or asset: " + path)
                if re.fullmatch(r"scripts/[a-z0-9-]+\.mjs", path) or path == "apps/web/src/school-readiness.mjs":
                    imports = re.findall(r"""(?:from\s+|import\s*(?:\(\s*)?)['"](\.{1,2}/[^'"]+)['"]""", payload.decode())
                    for relative in imports:
                        # Building signed Docker media needs a full clean checkout.
                        # Its source-only dependency is never needed for installation.
                        if path == "scripts/school-release.mjs" and relative == "./release-baseline.mjs":
                            continue
                        dependency = posixpath.normpath(posixpath.join(posixpath.dirname(name), relative))
                        if dependency not in names:
                            raise ValueError("Missing tool dependency: " + dependency)
                    (folder / path).parent.mkdir(exist_ok=True, parents=True)
                    (folder / path).write_bytes(payload)
        if archive.name == SCHOOL:
            if any(n.startswith(("scripts/company-", "apps/web/company/")) for n in names):
                raise ValueError("Company program found in the school tools")
        else:
            dist = prefix + "apps/web/company/dist/"
            assets = re.findall(r'(?:src|href)="(?:\./|/)?(assets/[^"]+)"', z.read(dist + "index.html").decode())
            if not assets or any(dist + ref not in names for ref in assets):
                raise ValueError("Missing company console assets")


def main():
    parser = argparse.ArgumentParser(description="Check the newly generated delivery kit before distribution")
    parser.add_argument("dest", type=Path)
    parser.add_argument("--with-ssh", action="store_true")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="smartoa-tools-") as temp:
        folders = []
        for name, role in ((SCHOOL, "school"), (COMPANY, "company"), (SSH, "ssh")):
            if role == "ssh":
                if not args.with_ssh:
                    continue
                rebuild_ssh(args.dest)
            folder = Path(temp) / role
            folder.mkdir()
            checked_modules(args.dest / name, folder, "company/" if role == "ssh" else "")
            folders.append(folder)
        subprocess.run(["node", ROOT / "scripts/delivery-kit-smoke.mjs", *folders], cwd=ROOT,
                       check=True, timeout=120)


if __name__ == "__main__":
    main()
