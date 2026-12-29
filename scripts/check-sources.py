"""Check selected upstream code without contacting a remote."""
import argparse
from hashlib import sha256, sha1
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--git", action="store_true", help="also check file contents against the local source trees")
options = parser.parse_args()
for repo in json.loads((ROOT / "vendor/sources.json").read_text(encoding="utf-8")):
    path = ROOT / "vendor" / repo["name"]
    files = sorted((f.relative_to(path).as_posix(),f) for f in path.rglob("*") if f.is_file())
    if options.git:
        git = ROOT / ".local/git" / repo["cache"]
        entries = subprocess.check_output(["git", "-C", str(git), "ls-tree", "-rz", repo["revision"], "--", *repo["sourceDirs"]])
        upstream = {}
        for line in entries.split(b"\0"):
            if line:
                meta, name = line.split(b"\t", 1)
                upstream[name.decode("utf-8")] = meta.split()[-1].decode("ascii")
    digest = sha256()
    for name, file in files:
        data = file.read_bytes()
        if options.git:
            blob = sha1(b"blob %d\0" % len(data) + data, usedforsecurity=False).hexdigest()
            if upstream.get(name) != blob:
                raise SystemExit("Upstream mismatch: " + str(file))
        digest.update(name.encode("utf-8") + b"\0" + sha256(data).digest())
    result = digest.hexdigest()
    print(repo["name"], len(files), result)
    if not (path / "LICENSE").is_file() or (len(files),result) != (repo["count"],repo["digest"]):
        raise SystemExit("Check upstream file list for " + repo["name"])

sdk = ROOT / "vendor/wxjava"
records = json.loads((sdk / "sources.json").read_text(encoding="utf-8"))
for record in records:
    item = sdk / record["name"]
    if item.parent != sdk or sha256(item.read_bytes()).hexdigest() != record["sha256"]:
        raise SystemExit(f"WxJava snapshot changed: {item.name}")
print(f"WxJava: verified {len(records)} source, POM and license files.")
