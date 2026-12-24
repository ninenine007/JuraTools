#!/usr/bin/env python3
"""Assemble utilities/pdf-organizer.html from page.src.html.

    python3 assemble.py            # → ../../pdf-organizer.html

Inlines engine.js, app.js and the two vendored libraries — pdf.js 4.10.38
legacy build (Apache-2.0: viewing, text) and pdf-lib 1.17.1 (MIT: writing) — and
the Anuphan typeface (OFL, Thai and Latin subsets, base64),
so the page works opened from disk, offline (House Style §1).
"""
import base64
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEST = HERE.parents[1] / "pdf-organizer.html"
PARTS = {
    "/*@PDFLIB@*/": "vendor/pdf-lib.min.js",
    "/*@PDFJS@*/": "vendor/pdf.min.mjs",
    "/*@PDFWORKER@*/": "vendor/pdf.worker.min.mjs",
    "/*@ENGINE@*/": "engine.js",
    "/*@APP@*/": "app.js",
}

page = (HERE / "page.src.html").read_text(encoding="utf-8")
for token, name in PARTS.items():
    js = (HERE / name).read_text(encoding="utf-8")
    js = re.sub(r"^//# sourceMappingURL=.*$", "", js, flags=re.M).strip()
    if token == "/*@PDFWORKER@*/":
        # Chrome refuses module workers on file:// pages; without its export
        # line the worker also runs as a classic one, which works everywhere.
        js, n = re.subn(r"export\s*\{[^}]*\};?\s*$", "", js)
        if n != 1:
            sys.exit(f"{name}: expected one trailing export statement")
    if re.search(r"</?script|<!--", js, re.I):
        sys.exit(f"{name} contains a script tag or an HTML comment — cannot be inlined")
    if page.count(token) != 1:
        sys.exit(f"page.src.html must contain {token} exactly once")
    page = page.replace(token, js)
for token, name in {"@FONT_THAI@": "anuphan-thai", "@FONT_LATIN@": "anuphan-latin"}.items():
    if page.count(token) != 1:
        sys.exit(f"page.src.html must contain {token} exactly once")
    page = page.replace(token, base64.b64encode((HERE / f"vendor/{name}-wght-normal.woff2").read_bytes()).decode())
DEST.write_text(page, encoding="utf-8")
print(f"{DEST.name}: {DEST.stat().st_size:,} bytes")
