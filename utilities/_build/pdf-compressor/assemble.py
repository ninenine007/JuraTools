#!/usr/bin/env python3
"""Assemble utilities/pdf-compressor.html from page.src.html.

    python3 assemble.py            # → ../../pdf-compressor.html

Inlines engine.js, worker.js and app.js, and shares pdf-lib 1.17.1 (MIT) and the
Anuphan typeface (OFL) with ../pdf-organizer/vendor, so the page works opened
from disk, offline (House Style §1).
"""
import base64
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENDOR = HERE.parent / "pdf-organizer" / "vendor"
DEST = HERE.parents[1] / "pdf-compressor.html"
PARTS = {
    "/*@PDFLIB@*/": VENDOR / "pdf-lib.min.js",
    "/*@ENGINE@*/": HERE / "engine.js",
    "/*@WORKER@*/": HERE / "worker.js",
    "/*@APP@*/": HERE / "app.js",
}

page = (HERE / "page.src.html").read_text(encoding="utf-8")
for token, path in PARTS.items():
    js = re.sub(r"^//# sourceMappingURL=.*$", "", path.read_text(encoding="utf-8"), flags=re.M).strip()
    if re.search(r"</?script|<!--", js, re.I):
        sys.exit(f"{path.name} contains a script tag or an HTML comment — cannot be inlined")
    if page.count(token) != 1:
        sys.exit(f"page.src.html must contain {token} exactly once")
    page = page.replace(token, js)
for token, name in {"@FONT_THAI@": "anuphan-thai", "@FONT_LATIN@": "anuphan-latin"}.items():
    if page.count(token) != 1:
        sys.exit(f"page.src.html must contain {token} exactly once")
    page = page.replace(token, base64.b64encode((VENDOR / f"{name}-wght-normal.woff2").read_bytes()).decode())
DEST.write_text(page, encoding="utf-8")
print(f"{DEST.name}: {DEST.stat().st_size:,} bytes")
