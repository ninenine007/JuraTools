# Build — pdf-compressor.html (ย่อไฟล์ PDF จากสแกน)

```
node --test ../../../tests/pdf-compressor.test.mjs ../../../tests/pdf-compressor-ui.test.mjs
python3 assemble.py            # → ../../pdf-compressor.html
```

Edit `page.src.html`, `engine.js`, `worker.js` or `app.js`, never the assembled page.
pdf-lib and the Anuphan typeface are shared with `../pdf-organizer/vendor/`.

## How it works

1. **Only the picture is swapped.** A page counts as a scan when exactly one image covers over
   80% of it (`survey`). That image object is replaced; the OCR text, links and bookmarks are
   the original ones. Any other page is left as it was, and the page says why.
2. **Each page is sorted** (`classify`): tone (photos, grey panels), colour, faint marks
   (pencil) or text. Before colour is looked for, the ordinary flaws of a colour scan are
   discounted: red and blue are laid back over green (`align`), paper may be browner in places,
   small spots do not add up, and bands along a side of the sheet (lid, shadow) are left out.
   One setting says what is then kept in colour: colour, pictures and faint marks; pictures
   only; or nothing.
   Pages are overridden one at a time or in bulk, across files: click and Shift-click, by
   reason, or by page number. Only pages in view can be selected, and a bulk change can be undone.
3. **Text pages** are averaged down to 400 DPI, cut to black and white at 150 of 255 relative
   to the paper around each spot, cleared of marks under 20 pixels at 600 DPI (0.036 mm²), and
   stored as CCITT Group 4.
4. **Colour pages** become JPEG at 300 DPI. In automatic mode, a page that would not get
   smaller keeps its original image.

## Why these settings

Compared on one 30-page 600 DPI grey scan of a Thai law book, kept outside the repo:

- **G4, not JBIG2.** JBIG2 files are about 40% smaller but slower to draw (Poppler: 296 ms a
  page against 106 ms at 600 DPI), and the slowness was noticed in Preview. JBIG2 symbol coding
  is ruled out altogether: it can swap similar characters.
- **400 DPI.** Edges look jagged at 300 when zoomed; 600 is larger and slower.
- **No edge smoothing.** It saves 4% but closes some of the small loops in Thai letters.
- **No strips.** Cutting a page into eight images sped up zooming in Poppler, not in Preview.

## Limits

JPEG 2000, CMYK, indexed and masked images are left alone, as are pages built from several
images. CCITT and JBIG2 pages are already black and white, and are left alone too.
The colour and faint-mark thresholds were tuned on 21 pages made from one real scan with stamps,
pen, marker, photos and scanner flaws drawn in, not on a range of real colour scans.
Pen in very dark blue is read as black.
