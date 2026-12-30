"""Check the GitHub signature and contents. Never execute files being inspected."""

import argparse
import hashlib
import json
import re
import subprocess
import tarfile
from pathlib import Path, PurePosixPath

REPO = "Kav-K/Bellmark"
WORKFLOW = REPO + "/.github/workflows/release.yml"


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def verify_signature(folder, commit, cli="gh"):
    require(re.fullmatch(r"[0-9a-f]{40}", commit), "Use a full Git commit")
    subprocess.run(
        [
            cli,
            "attestation",
            "verify",
            str(folder / "bellmark.tar"),
            "--bundle",
            str(folder / "bellmark.sigstore.json"),
            "--repo",
            REPO,
            "--signer-workflow",
            WORKFLOW,
            "--source-ref",
            "refs/heads/main",
            "--source-digest",
            commit,
            "--deny-self-hosted-runners",
            "--predicate-type",
            "https://slsa.dev/provenance/v1",
            "--cert-oidc-issuer",
            "https://token.actions.githubusercontent.com",
        ],
        check=True,
        timeout=120,
    )


def read_payload(folder, commit):
    require(re.fullmatch("[a-f0-9]{40}", commit), "Bad revision")
    raw = (folder / "release.json").read_bytes()
    meta = json.loads(raw)
    require(
        meta["repository"] == REPO and meta["schema"] == 1 and meta["commit"] == commit,
        "Wrong source",
    )
    archive = folder / "bellmark.tar"
    require(0 < archive.stat().st_size < 128 * 1024 * 1024, "Unexpected size")
    signed = {}
    with tarfile.open(archive, "r:") as bundle:
        for member in bundle:
            n = member.name
            require(
                member.isfile()
                and not member.issparse()
                and not member.linkname
                and member.mode == 0o444
                and member.size < 32 * 1024 * 1024,
                "Unexpected file",
            )
            parts = PurePosixPath(n)
            require(
                n not in signed
                and not parts.is_absolute()
                and str(parts) == n
                and ".." not in parts.parts
                and "\\" not in n
                and n != ".",
                "Bad archive path",
            )
            record = bundle.extractfile(member).read()
            if n == "release.json":
                require(record == raw, "Manifest differs from the signed copy")
            else:
                require(
                    digest(record) == meta["files"].get(n), "Unlisted or changed file"
                )
            signed[n] = record
    require(set(signed) == set(meta["files"]) | {"release.json"}, "Missing file")
    for required in [
        "server.js",
        "src/discord/intake.js",
        "src/reminders/schema.sql",
        "src/phone/schema.sql",
        "src/shared/runtime.js",
        "tools/publish.js",
        "phone-service.js",
        "time-service.js",
        "src/assistant/request.js",
        "src/assistant/ledger.js",
        "static/index.html",
        "package-lock.json",
    ]:
        require(required in signed, "Incomplete payload")
    receipt = {
        "commit": commit,
        "manifestSHA256": digest(raw),
        "bundleSHA256": digest(archive.read_bytes()),
    }
    return signed, receipt


def unpack(files, receipt, directory):
    # Caller must supply a new directory, inaccessible to other writers.
    directory.mkdir(mode=0o700)
    out = directory / "app"
    out.mkdir(mode=0o755)
    for path, raw in files.items():
        p = out / path
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("xb") as writer:
            writer.write(raw)
        p.chmod(0o444)
    for d in out.rglob("*"):
        if d.is_dir():
            d.chmod(0o555)
    r = directory / "receipt.json"
    r.write_text(json.dumps(receipt, sort_keys=True) + "\n")
    r.chmod(0o444)
    out.chmod(0o555)
    directory.chmod(0o555)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("commit")
    p.add_argument("--folder", type=Path, default=Path("dist"))
    p.add_argument(
        "--install", type=Path, help="Create a new immutable release directory"
    )
    p.add_argument("--cli", default="gh")
    args = p.parse_args()
    verify_signature(args.folder, args.commit, args.cli)
    files, receipt = read_payload(args.folder, args.commit)
    if args.install:
        unpack(files, receipt, args.install)
    print(json.dumps(receipt, sort_keys=True))


if __name__ == "__main__":
    main()
