# Build — scan-cropper.html (ตัดภาพจากไฟล์สแกน)

```
node --test ../../../tests/scan-cropper.test.mjs    # drawn pages, no real documents
python3 assemble.py                                 # → ../../scan-cropper.html
python3 assemble.py --check
```

Edit `page.src.html`, `page.js` or `scan-engine.js`, never the assembled page. pdf.js is
shared with `../stamp-receipt-splitter/assets/`. `assets/` holds IBM Plex Sans Thai (OFL), embedded by `assemble.py`.

## How it works

1. **Lid down or lid up.** The rim of the page says whether the glass is white or black
   behind the pieces; each has its own threshold.
2. **Areas, then rectangles.** Ink within 2 mm (1 mm on black) joins into one area, and
   the smallest rectangle round it gives the size and the angle.
3. **Two pieces joined** are cut along an almost empty straight line, but only when the
   halves fit their own rectangles over 4.5% better than the whole fits one. Otherwise the
   space between two printed lines would do. A strip that broke off goes back the same way.
4. **The scanner's own JPEG** is lifted out of the PDF when a page is one plain full-page
   JPEG (`rawJpeg`). Anything else is drawn by pdf.js.
5. **Cards** are pieces within 3 mm of 85.6 × 54 mm.
6. **Certified ID Copy** and this page pass files window to window with `postMessage`.

## Accuracy

Measured on 6 A3 scans from one TOSHIBA e-STUDIO2521AC, kept outside the repo:

- Lid down, 4 pages of receipts: 25 of 25 found, centres within 2.3 mm of the Stamp Receipt Splitter's.
- Lid up, 2 pages of staple boxes: 16 of 18 framed. One frame came out about 1 cm too long
  where a neighbour's corner touched, and one box printed in the same black as the background
  broke into pieces. Both need a frame drawn by hand.

## Known limits

- White paper on a white lid shows its print, not its edges: scan with the lid up.
- Aligned pieces under 2 mm apart come out as one: “แบ่งเป็น 2 ชิ้น”.
- It does not know which way up a piece reads.
- Real ID cards and plain white sheets have not been tried yet.
