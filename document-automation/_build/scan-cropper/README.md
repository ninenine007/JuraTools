# Build — scan-cropper.html (ตัดภาพจากไฟล์สแกน)

```
node --test ../../../tests/scan-cropper.test.mjs    # drawn pages, no real documents
python3 assemble.py                                 # → ../../scan-cropper.html
python3 assemble.py --check
```

Edit `page.src.html`, `page.js` or `scan-engine.js`, never the assembled page. pdf.js is
shared with `../stamp-receipt-splitter/assets/`. `assets/` holds IBM Plex Sans Thai (OFL), embedded by `assemble.py`.

## How it works

1. **The background is what runs round the rim:** a white lid, the dark of an open one, or
   coloured paper laid over the pieces (up to three colours when it does not reach every side).
2. **Areas, then rectangles.** Ink within 2 mm (1 mm off white) joins into one area, and
   the smallest rectangle round it gives the size and the angle. A solid piece is then
   moved to the outermost clear step in colour, which leaves its shadow outside (`refine`).
   White paper on a white lid is found in a second pass by the hairline of shadow along
   its edges (`hairlines`).
3. **Two pieces joined** are cut along an almost empty straight line, but only when the
   halves fit their own rectangles over 4.5% better than the whole fits one. Otherwise the
   space between two printed lines would do. Between solid pieces the empty line is enough. A strip that broke off goes back the same way.
4. **The scanner's own JPEG** is lifted out of the PDF when a page is one plain full-page
   JPEG (`rawJpeg`). Anything else is drawn by pdf.js.
5. **Cards** are pieces within 1.6 mm of 85.6 × 54 mm.
6. **Certified ID Copy** and this page pass files window to window with `postMessage`.

## Accuracy

Measured on 13 pages from one TOSHIBA e-STUDIO2521AC, kept outside the repo. A piece counts
when its frame needs no change.

| Pages | Right |
|---|---|
| Receipts, lid down (4) | 25 of 25 |
| Staple boxes, lid up (2) | 17 of 18: one is printed in the black of the background |
| Three plastic cards on white, black and navy (3) | 9 of 9, each within 0.5 mm of 85.6 × 54 mm |
| Postal forms, lid down (1) | 2 of 2 |
| Ten forms and name cards, lid down (1) | 10 of 10, four of them white cards on the white lid |
| The same ten, lid up (1) | 7 of 10: light leaking in at the front edge joins three cards |
| The same ten, over three background colours at once (1) | 8 of 10 |

## Known limits

- Light at the edge of the glass, with the lid partly open, joins what lies in it.
- Aligned printed pieces under 2 mm apart come out as one: “แบ่งเป็น 2 ชิ้น”.
- It does not know which way up a piece reads.
- White sheets of A5 and larger on a white lid have not been tried yet.
