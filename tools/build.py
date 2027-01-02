"""Produce a deterministic archive with no host configuration or secrets."""

import hashlib
import io
import json
import re
import subprocess
import tarfile
from pathlib import Path

from assets import assets

ROOT = Path(__file__).resolve().parent.parent
# Every shipped application file is listed explicitly. Tests, docs and host files stay out.
SOURCES = [
    "LICENSE",
    "package-lock.json",
    "package.json",
    "phone-service.js",
    "server.js",
    "time-service.js",
    "src/assistant/access.js",
    "src/assistant/billing.js",
    "src/assistant/calendar.js",
    "src/assistant/ledger.js",
    "src/assistant/policy.js",
    "src/assistant/request.js",
    "src/assistant/recurring.js",
    "src/assistant/summary.js",
    "src/companion/api.js",
    "src/companion/settings.js",
    "src/companion/apple.js",
    "src/companion/push.js",
    "src/companion/retry.js",
    "src/companion/setup.js",
    "src/companion/devices.js",
    "src/companion/firebase.js",
    "src/discord/chat.js",
    "src/discord/commands.js",
    "src/discord/components.js",
    "src/discord/direct-actions.js",
    "src/discord/direct-language.js",
    "src/discord/embeds.js",
    "src/discord/events.js",
    "src/discord/gateway.js",
    "src/discord/connection.js",
    "src/discord/manage.js",
    "src/assistant/management.js",
    "src/discord/intake.js",
    "src/discord/interactions.js",
    "src/discord/links.js",
    "src/discord/messages.js",
    "src/discord/phone.js",
    "src/discord/phone-cards.js",
    "src/discord/phone-defaults.js",
    "src/discord/phrases.js",
    "src/discord/registration.js",
    "src/discord/review.js",
    "src/discord/time-help.js",
    "src/phone/billing.js",
    "src/phone/budget.js",
    "src/phone/keypad.js",
    "src/phone/contacts.js",
    "src/phone/content.js",
    "src/phone/delivery.js",
    "src/phone/lines.js",
    "src/phone/policy.js",
    "src/phone/receipts.js",
    "src/phone/schema.sql",
    "src/phone/setup.js",
    "src/phone/store.js",
    "src/phone/templates.js",
    "src/phone/texts.js",
    "src/phone/twilio.js",
    "src/phone/usage.js",
    "src/phone/verification.js",
    "src/reminders/access.js",
    "src/reminders/accounts.js",
    "src/reminders/drafts.js",
    "src/reminders/installations.js",
    "src/reminders/interpretation.js",
    "src/reminders/items.js",
    "src/reminders/limits.js",
    "src/reminders/conversations.js",
    "src/reminders/deliveries.js",
    "src/reminders/planner.js",
    "src/reminders/persistence.js",
    "src/reminders/policy.js",
    "src/reminders/queue.js",
    "src/reminders/recurrence.js",
    "src/reminders/patterns.js",
    "src/reminders/briefing.js",
    "src/reminders/duplicates.js",
    "src/reminders/retention.js",
    "src/reminders/schema.sql",
    "src/reminders/time.js",
    "src/reminders/undo.js",
    "src/reminders/wall-clock.js",
    "src/reminders/zone-input.js",
    "src/reminders/worker.js",
    "src/shared/constants.js",
    "src/shared/crypto.js",
    "src/shared/rpc.js",
    "src/shared/runtime.js",
    "src/shared/sqlite.js",
    "src/shared/validation.js",
    "src/web/admin.js",
    "src/web/admission.js",
    "src/web/android.js",
    "src/web/assets.js",
    "src/web/calendar.js",
    "src/web/keypad.js",
    "src/web/capacity.js",
    "src/web/directory.js",
    "src/web/http.js",
    "src/web/owner.js",
    "src/web/phone.js",
    "src/web/router.js",
    "src/web/session.js",
    "src/web/site.js",
    "src/web/subscription.js",
    "src/web/throttle.js",
    "static/assets/brand.png",
    "tools/publish.js",
]
REPO = "Kav-K/Bellmark"


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def output(meta):
    return (
        json.dumps(meta, sort_keys=True, ensure_ascii=True, separators=(",", ":"))
        + "\n"
    ).encode()


def sources(root):
    # A new runtime module must be reviewed and explicitly listed. Otherwise
    # tests against the checkout can pass while the released service fails.
    runtime = {
        p.relative_to(root).as_posix()
        for p in (root / "src").rglob("*")
        if p.suffix in (".js", ".sql")
    }
    check(
        runtime == {p for p in SOURCES if p.startswith("src/")},
        "Runtime source list differs from the release allowlist",
    )
    public = {"static/" + name: raw for name, raw in assets(root).items()}
    paths = SOURCES + list(public)
    packages = json.loads((root / "package-lock.json").read_bytes())["packages"]
    for key, info in packages.items():
        if not key:
            continue
        check(
            key.startswith("node_modules/")
            and info["resolved"].startswith("https://registry.npmjs.org/")
            and info["integrity"].startswith("sha512-"),
            "Require integrity-pinned npm dependencies",
        )
        check((root / key / "package.json").is_file(), "Missing runtime dependency")
    for p in (root / "node_modules").rglob("*"):
        check(not p.is_symlink(), "No links allowed in release")
        n = p.relative_to(root).as_posix()
        if p.is_file() and n != "node_modules/.package-lock.json":
            check(
                any(n.startswith(k + "/") for k in packages if k), "Unknown dependency"
            )
            paths.append(n)
    for name in sorted(paths):
        if name in public:
            yield name, public[name]
            continue
        f = root / name
        check(f.is_file() and not f.is_symlink(), "Missing input " + name)
        raw = f.read_bytes()
        yield name, raw


def build(root, commit, out):
    check(re.fullmatch("[0-9a-f]{40}", commit), "Expected a full Git revision")
    manifest = {"repository": REPO, "schema": 1, "commit": commit, "files": {}}
    out.mkdir(exist_ok=True, parents=True)
    name = out / "bellmark.tar"
    with tarfile.open(name, "w", format=tarfile.USTAR_FORMAT) as archive:

        def add(n, raw):
            info = tarfile.TarInfo(n)
            info.mode = 0o444
            info.mtime = 0
            info.size = len(raw)
            archive.addfile(info, io.BytesIO(raw))

        for rel, b in sources(root):
            manifest["files"][rel] = sha(b)
            add(rel, b)
        raw = output(manifest)
        add("release.json", raw)
        (out / "release.json").write_bytes(raw)
    checksum = sha(name.read_bytes())
    (out / "SHA256SUMS").write_text(
        checksum + "  bellmark.tar\n" + sha(raw) + "  release.json\n"
    )
    print(commit, checksum, len(manifest["files"]), "files")


if __name__ == "__main__":
    revision = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
    ).strip()
    build(ROOT, revision, ROOT / "dist")
