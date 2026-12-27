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
   Fainter sheets, two or three levels off the lid, are looked for where print is left over
   with no sheet round it (`faint`, `sheets`): lines averaged over 5 mm, built into
   rectangles, and believed on little proof only at a size paper comes in (`SHEETS`).
   The page then says that a frame was placed by size. Paper exactly as white as the lid
   shows one dark side at most: that line is taken as a sheet of its height, as wide as the
   writing on it. Writing with no edge at all comes out as one block.
   Off white, a second opinion spreads in from the rim over all that changes gradually
   (`flood`), which copes with light fading across the glass. The better outlined frame wins.
3. **Two pieces joined** are cut along an almost empty straight line, but only when the
   halves fit their own rectangles over 4.5% better than the whole fits one. Otherwise the
   space between two printed lines would do. Between solid pieces the empty line is enough. A strip that broke off goes back the same way.
4. **The scanner's own JPEG** is lifted out of the PDF when a page is one plain full-page
   JPEG (`rawJpeg`). Anything else is drawn by pdf.js.
5. **Cards** are pieces within 1.6 mm of 85.6 × 54 mm.
6. **Certified ID Copy** and this page pass files window to window with `postMessage`.

## Accuracy

Counted in Chromium on 33 pages from one TOSHIBA e-STUDIO2521AC, kept outside the repo. A
piece counts when its frame needs no change. **The rules were tuned on these same pages**, so
expect less on others.

| Pages | Right |
|---|---|
| Receipts, lid down (4) | 25 of 25 |
| Name cards, postal forms, a ruler and a white A5, lid down (5) | 31 of 31, 20 of them white paper on the white lid |
| ID-size plastic cards on white, black and navy (3) | 9 of 9, each within 0.5 mm of 85.6 × 54 mm |
| ID photographs, lid down and up (2) | 28 of 28; a white border may be left out with the lid down |
| A5 sheet or note, lid down and up (7) | 7 of 7, also with the lid half open |
| Staple boxes, lid up (2) | 17 of 18: one is as black as the background |
| Cards and forms, lid up (3) | 20 of 23: light leaking in joined two cards and hid a ruler |
| Two handwritten sheets as white as the lid (1) | 2 of 2; the far side follows the writing, not the paper |
| Scanned in pure black and white (5) | 3 of 5: white on white leaves no edge at all |
| Three background colours at once (1) | 6 of 10 |

## Known limits

- Light at the edge of the glass: what lies in it is left without a frame, and the page says so.
- Aligned printed pieces under 2 mm apart come out as one: “แบ่งเป็น 2 ชิ้น”.
- A blank sheet on a white lid is not looked for.
- It does not know which way up a piece reads.
- An A3 page takes about 3 to 8 seconds.
