# Design brief — Scan Cropper (ตัดภาพจากไฟล์สแกน)

## 1. What the tool is

Turns scanned PDF pages into images, cuts out and straightens each piece on the glass, and
places cards at real size on an A4 Word page. Single self-contained HTML file, vanilla JS,
no network. **Assembled** by `_build/scan-cropper/assemble.py`: restyle `page.src.html`
there, never the assembled file.

The page is a flatbed scanner: a pale housing and one sheet of dark glass that holds the
work. Empty, the glass is the drop zone. With files, it is the page being checked, with
rulers in the page's own millimetres. Coral marks what is selected or cut, and the one
call to action, nothing else. IBM Plex Sans Thai (OFL) is embedded.

## 2. Page structure

```
nav.nav · header.wrap
div.wrap                       #fileInput #drop(#dropTitle) #fromCopy #progress #fileWarn
section.does                   what it does; hidden once files are open
div.app                        hidden until files are open
  main > #pageCard             .bar-t (tools) · #tabs · #bed > .rule > #rx #ry #view(#pgImg #ov) · #pgTip
       > #listCard             #list > article.it
  aside.pv                     settings · pieces · Word (#a4 #wordTip) · whole pages · reset
footer · dialog#zoom · #toast
```

## 3. Locked contract

- **IDs:** all of the above, plus `btnDraw btnSplit btnTurn btnDel btnUndo btnFree gap pgName pgSize progText progBar nOut nPages btnPages btnZip btnPdf btnDocx btnCopy btnReset zoomImg zoomClose engineSrc pdfWorkerSrc` and one `o_<setting>` control per key of `DEF` in `page.js`.
- **Text set by script:** `btnZip`, `btnPages` and `dropTitle`, so no icons inside those.
- **Icons used by script:** symbols `#i-turn`, `#i-up`.
- **`data-`:** `data-page` (tabs), `data-act` = `zoom turn edit up`, `data-f` = `on name card`, `data-h` = `r`, `s0–3`, `c0–3` (handles), `data-id`.
- **State classes:** `body.has-files`, `body.busy`, `.drop.over`, `.btn.on`, `#tabs .on`, `.it.off`, `.it.sel`, `#view.drawing`, svg `.pc.sel` / `.pc.off`, `#toast.show`.
- `fit()` sets the width of `#view` and `#rx`, the height of `#ry`, and `--mm` on `#bed`. It takes 26px for the vertical ruler: change that column and `fit()` together.
- The svg's viewBox is the page in mm and must cover the image exactly.

## 4. Free to change

Colours, type, spacing, radii, the illustration, breakpoints, and the order of the export sections.

## 5. Worth preserving

- **Two frame colours that read on both black and white glass**, with the piece's number in the middle and a thick line on its top edge.
- **The pieces sit on a tinted mat**, so white paper and its cut edge can be seen.
- **The Word preview is to scale.**
