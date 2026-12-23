# Build — stamp-receipt-splitter.html (แยกใบเสร็จรับเงิน ภ.ส.1ง)

```
node --test test/engine.test.js     # drawn receipts, invented numbers
python3 assemble.py                 # → ../../stamp-receipt-splitter.html
python3 assemble.py --check         # is the page what these sources build?
```

Edit `page.src.html`, `page.js` or `receipt-engine.js`, never the assembled page.

| File | What it is |
|---|---|
| `receipt-engine.js` | Finds, straightens and reads the receipts. Pure: pixels in, objects out |
| `page.js`, `page.src.html` | The page. The engine runs in a worker built from its own source |
| `glyphs.json` | The receipt printer's digits 0–9, each an 18×40 average |
| `build_glyphs.js` | Makes `glyphs.json` from real scans kept **outside** the repo |
| `assets/` | pdf.js 3.11.174, legacy build (Apache-2.0), hashes pinned in `assemble.py`. Run with `isEvalSupported: false`, which closes CVE-2024-4367 |

## How it works

1. **Count by ink, not by paper.** Receipts 1 mm apart on the glass merge into one yellow
   shape, but their print never comes that close.
2. **The printed number decides which way is up.** The document number is 29 cells of a
   fixed-pitch font with dashes at 9, 18, 20 and 23. Upright it scores about 14; any
   other line, or the same line upside down, scores under 9.
3. **Read by comparison** with the ten digits. A digit that matches poorly, or matches two
   almost equally, marks the number for checking.
4. **Paper edges from the yellow pattern**, using its 3.9 mm line spacing to tell this
   receipt from a neighbour. On a grey scan the edges are estimated and marked so.

## Accuracy

Measured on 4 scanned pages, 25 images of 18 receipts, all from one office and one day.
Each page was read with digits made from the other three pages: 25 of 25 document
numbers and 25 of 25 receipt numbers were right. Digit 8 has only a few samples. Receipts
from another office's printer have not been tried; if they read badly, add them to the
folder `build_glyphs.js` reads and run `--holdout` again.

Not modelled: the amount, the payer, any form other than ภ.ส.1ง, and photos taken at an angle.
