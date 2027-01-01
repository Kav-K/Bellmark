"""Assemble the browser files used by the release and offline UI tests."""

import base64
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# Flatten these explicit inputs so existing links and cache rules stay valid.
FILES = {
    "pages": [
        "index.html",
        "calendar.html",
        "terms.html",
        "privacy.html",
        "verify.html",
        "owner.html",
    ],
    "scripts": ["site.js", "verify.js", "limits.js"],
    "styles": ["site.css", "limits.css"],
    "assets": [
        "DM-Sans-OFL.txt",
        "Fraunces-OFL.txt",
        "bell.svg",
        "display.woff2",
        "font.woff2",
        "robots.txt",
        "sitemap.xml",
        "bellmark-21855ea01957.png",
    ],
}
# One classic script, no transpiler. Each input is separately syntax checked in CI.
CALENDAR = [
    "controls",
    "session",
    "agenda",
    "settings",
    "subscription",
    "phone",
    "time-reading",
    "compose",
    "start",
]


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def source(root, name):
    path = root / "static" / name
    check(
        path.is_file() and not path.is_symlink() and not path.parent.is_symlink(),
        "Missing asset " + name,
    )
    return path.read_bytes()


def embed_previews(root, html):
    """Serve the three public examples on the consent page without third-party requests."""
    for step in ("verify", "before", "after"):
        source = root / "docs" / "sms" / (step + ".jpg")
        check(source.is_file() and not source.is_symlink(), "Missing sample screenshot")
        image = source.read_bytes()
        check(
            image.startswith(b"\xff\xd8")
            and image.endswith(b"\xff\xd9")
            and len(image) < 100_000,
            "Expected a small JPEG sample",
        )
        placeholder = ("../../docs/sms/" + source.name).encode()
        check(html.count(placeholder) == 1, "Check screenshot reference")
        html = html.replace(
            placeholder, b"data:image/jpeg;base64," + base64.b64encode(image)
        )
    return html


def assets(root=ROOT):
    output = {}
    for folder, names in FILES.items():
        for name in names:
            check(name not in output, "Duplicate asset " + name)
            output[name] = source(root, folder + "/" + name)
    output["terms.html"] = embed_previews(root, output["terms.html"])
    output["limits.js"] = (
        source(root, "scripts/users.js") + b"\n;\n" + source(root, "scripts/deliveries.js") + b"\n;\n" + output["limits.js"]
    )
    output['site.css'] += b'\n' + source(root, 'styles/preferences.css')
    output["limits.css"] += b"\n" + source(root, "styles/users.css")
    output["calendar.js"] = b"\n;\n".join(
        source(root, "calendar/" + part + ".js") for part in CALENDAR
    )
    return output


if __name__ == "__main__":
    destination = Path(sys.argv[1])
    destination.mkdir(exist_ok=True, parents=True)
    for name, raw in assets().items():
        (destination / name).write_bytes(raw)
