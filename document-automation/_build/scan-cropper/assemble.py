#!/usr/bin/env python3
"""Assemble document-automation/scan-cropper.html.

    python3 assemble.py            # → ../../scan-cropper.html
    python3 assemble.py --check    # exits 1 if the page is not what these sources build

Inlines into page.src.html: page.js, the engine and pdf.js 3.11.174 (legacy build,
Apache-2.0, shared with stamp-receipt-splitter), so the page works opened from disk, offline (House Style §1).
"""
import hashlib
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEST = HERE.parents[1] / "scan-cropper.html"
PINNED = {
    "../stamp-receipt-splitter/assets/pdf.min.js": "978fd1b2d134a98e98966186a97777bebf87d8e770dadab1ece3687e21a5aa6c",
    "../stamp-receipt-splitter/assets/pdf.worker.min.js": "38cde5311957b86bc3669f93e7d2566de333a90055ed6635bef60d9bf00e96f2",
}


def js(path: str) -> str:
    raw = (HERE / path).read_bytes()
    if path in PINNED and hashlib.sha256(raw).hexdigest() != PINNED[path]:
        sys.exit(f"{path} is not the pinned file")
    text = raw.decode("utf-8")
    if re.search(r"</script|<!--", text, re.I):
        sys.exit(f"{path} cannot be inlined in a <script>")
    return re.sub(r"\n?//# sourceMappingURL=\S+\s*$", "", text)


page = (HERE / "page.src.html").read_text(encoding="utf-8")
parts = {
    "__ENGINE_JS__": js("scan-engine.js"),
    "__PDF_WORKER_JS__": js("../stamp-receipt-splitter/assets/pdf.worker.min.js"),
    "__PDF_JS__": js("../stamp-receipt-splitter/assets/pdf.min.js"),
    "__PAGE_JS__": js("page.js"),
}
for token, text in parts.items():
    if page.count(token) != 1:
        sys.exit(f"{token} must appear once in page.src.html")
    page = page.replace(token, text)
if "--check" in sys.argv:
    sys.exit(0 if DEST.exists() and DEST.read_text(encoding="utf-8") == page else "scan-cropper.html is out of date — run assemble.py")
DEST.write_text(page, encoding="utf-8")
print(DEST.name, f"{len(page.encode()) / 1e6:.2f} MB")
