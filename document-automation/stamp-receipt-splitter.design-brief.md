# Design brief — Stamp Receipt Splitter (แยกใบเสร็จรับเงิน ภ.ส.1ง)

## 1. What the tool is

Takes scans with several Revenue Department stamp-duty receipts on a page and gives back
one straightened image per receipt, sorted by document number, as a PDF or a ZIP. The
lawyer checks two things before exporting: that every receipt was found, and that every
number was read correctly.

Single self-contained HTML file, vanilla JS, no network. It is **assembled** by
`_build/stamp-receipt-splitter/assemble.py`: restyle `page.src.html` there, never the
assembled file.

## 2. Page structure

```
nav.nav · header
div.app
  main.main
    section.card                     1 files      #drop #fileInput #progress #fileWarn
    section.card#pagesCard           2 pages      #pages > div > .pg-hd + .pg-view (img + svg)
    section.card#listCard            3 receipts   #list > article.rc
  aside.pv                           export       #nOut #summary #rFrom #rTo #nameFmt + buttons
footer · dialog#zoom · #toast
```

## 3. Locked contract

- **IDs:** `fileInput drop progress progText progBar fileWarn pagesCard pages listCard list nOut summary rFrom rTo nameFmt btnPdf btnZip btnReset zoom zoomImg zoomClose toast engineSrc pdfWorkerSrc`
- **`data-act`:** `draw` (page), `zoom toggle up down left right turn` (receipt, with `data-id`)
- **`data-f`:** `doc`, `rec` on the two number inputs. **`data-page`** on `.pg-view` and its draw button
- **State classes:** `.rc.check` a number needs checking · `.rc.off` not exported · `input.unsure` · `.pg-view.drawing` · svg `g.check` / `g.off` · `.drop.over` · `#toast.show`
- The svg's viewBox is the page in 300 dpi pixels and must cover the image exactly.
- `#engineSrc` runs on the page and is also the worker's source, so it keeps its ID.

## 4. Free to change

Colours, type, spacing, radii, icons, breakpoints, and the order inside a card.

## 5. Worth preserving

- **The printed number sits directly above the field** that holds the reading. Checking is
  comparing two lines, not opening an image.
- **Repeats stay visible, greyed, and can be put back.** Nothing is dropped silently.
- **The export panel states what is wrong** (numbers to check, missing, repeated) next to
  the download buttons.
