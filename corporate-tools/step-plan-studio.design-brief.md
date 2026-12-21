# Step Plan Studio — visual design brief

**File:** `JuraTools/corporate-tools/step-plan-studio.html` (single file: HTML + `<style>` + one IIFE `<script>`)
**Accent:** corporate purple, `--accent` in `:root`. This tool belongs to the corporate-tools collection.
**Scope of your pass:** everything inside `<style>`, the static markup in `<body>`, and the one
JS constant `CHART_CSS` (see §5). **Do not touch anything else in the `<script>`.**

---

## 1. What the tool is

A lawyer draws a group of companies and people as it stands today, then records a
restructuring one step at a time on the same chart: Holdco is incorporated, buys the operating
companies, an investor subscribes for new shares, one company is folded into another and
dissolved. Each step stores only what it changes, so moving through the steps replays the
plan. On every step the chart shows what is new, what changed and what went away. Beside the
chart the tool writes the change out in English and Thai, from the chart itself. The finished
plan goes out as a Word step plan with a diagram for each step.

It is the lawyer's version of a StructureFlow step plan. The chart is the product, and so is
the Word document that comes out of it.

What the interface should make people feel, most important first:

1. **I can see what this step does.** The change highlight (green new, amber changed with
   old → new, red struck-through removed) is the reason the tool exists. It must read at a
   glance, and it must still read when printed in black and white in Word.
2. **This chart is fit to send to a client.** Exported diagrams are what partners paste into
   memos. Boxes, lines and labels must look like a professional structure chart, not a
   developer's graph.
3. **The text is right.** The change sentences in the inspector are drafting, not chrome.
   Make them comfortable to read at length.

Register: a practitioner's instrument. Quiet, dense, precise. Closer to Linear or a
well-set legal opinion than to a SaaS landing page.

---

## 2. Layout as it stands

```
.topbar   crumbs · #projectName · #saveState · Undo/Redo · Projects · Settings · Image ▾ · Step plan document
.rail     (left, ~240px)  "Steps" · #stepList (step 0 = opening structure) · #addStepBtn · fine print
.work     (centre)        #canvas SVG (pan/zoom) · .toolbar (floats top, wraps; .banner-row inside it)
                          #legend (floats bottom-left, closable) · #empty overlay · #scrub (floats bottom-centre)
.insp     (right, ~330px) #insp: inspector for opening/step/entity/link/flow, rebuilt by JS
#pop      popover menus (Actions ▾, Layers ▾, Image ▾)
#dlg      <dialog> for quick actions, settings, projects
#docView  full-screen document view: .doc-top bar · #docSide (options) · #docPages (A4 sheets .sheet)
#toast    status line
.small-screen  shown under 900px instead of the app
```

No page scroll: the app is a full-height grid. The inspector and rail scroll on their own.

---

## 3. The JS contract: do not rename or remove

### IDs (looked up by the script)

`app banner canvas chart chartDefs chartStyle compareSel connectKind dlg dlgForm docBtn docClose
docCopy docPages docPrint docSide docView docWord empty emptyAdd emptyExample exportBtn fileIn
fitBtn insp layersBtn layoutBtn legend nextStep pop prevStep projectName projectsBtn redoBtn
rubber saveState scrub scrubLabel settingsBtn stepList toast undoBtn viewport work zoomIn zoomOut
zoomRead` and, created by JS inside dialogs, `fieldTable rows`.

Keep `#canvas > #chartStyle, #chartDefs, #viewport > (#chart, #rubber)` nested exactly like that.
`#banner` must stay inside `.banner-row` inside `.toolbar` (fit-to-view measures the toolbar's
bottom edge to keep the chart below it).

### Data attributes (event delegation reads these; keep them on whatever element you restyle)

`data-a data-act data-add-field data-add-row data-c data-close data-d data-dc data-del
data-del-field data-del-row data-dl data-dup data-ef data-eid data-example data-export data-ff
data-fid data-handle data-hold-rel data-id data-import data-k data-layer data-legend
data-lg-close data-lg-min data-lg-open data-new data-open data-pf data-reading data-rf data-rid data-sf data-step data-v
data-x`

### State the script sets (style these, don't rename them)

| Hook | Where | Meaning |
|---|---|---|
| `[hidden]` | `#empty #legend #pop #docView #fileIn` | shown/hidden by JS. Keep `[hidden]{display:none}` working. |
| `.sel` | chart `g.n` / `g.e` / `g.f` | selected box, link or flow |
| `.ghost` | chart `g.n` | a removed box drawn as a ghost (with `removed`) |
| `.on` | `.seg button` (EN/TH and similar), toggles in popovers and in `#docSide` | pressed option |
| `.active` | `.step-item` in `#stepList` | the step being viewed and edited |
| `.show` | `#toast` | toast visible |
| `.collapsed` | `#legend` | legend folded into its "Legend ▸" chip (default on a canvas under 760px) |
| `.err` | `.field` inputs | invalid value (a warning, never blocking) |
| `.panning` | `#canvas` | while dragging the background |
| `.ix` | `#canvas` | interactive chart (handles and hit-areas live) |
| `add / mod / del` | `.chg`, `.tag`, `.step-meta` counts | added / changed / removed, the same three colours everywhere |
| `added / changed / removed` | chart `g.n`, `g.e`, `.ctag` | change highlight on the chart |

### Class names the script writes into markup

Inspector and dialogs: `actions adder amt btn btn.link btn.primary btn.small btn.small.danger
callout callout.amber callout.info chg chg-list chk chkrow dlg-b dlg-f dlg-h fa fchg field fig
fine flow-row fn ft grow hint in in.amt item kbd li li.wide list mini mode-note
mode-note.manual nm num proj-row reading row2 row3 sec seg sheet step-item step-meta step-no
step-title step-warn stepblock sub sw sw.auto swatches tag total x lg-row lg-x lg-min lg-open`.

Chart (SVG): `n n-shape n-band n-pill n-strike n-warn handle hit nm sub ctag e e-<kind> e-line
lbl f f-line f-lbl f-no`. Relation kinds are `ownership control debt contract other`.

---

## 4. What the chart has to show (meaning, not current looks)

- **Entity kinds by shape**, and the shape is the only thing telling them apart in black and
  white: company = rectangle, individual = pill, partnership = hexagon, fund = double
  outline, trust = rounded rectangle, government = top band, third party / other = dashed
  outline.
- **Fill by jurisdiction or by kind** (user setting), or a manual colour per box. The pastel
  fills are in the JS constants `FILLS` and `KIND_FILL`. Propose replacements if you like, but
  put the new values in the brief's return note rather than editing the script. They must
  stay light enough for black text and still differ in greyscale.
- **Link kinds by line style first, colour second**: shareholding solid with arrow and %,
  control purple dashed, debt blue dashed with amount, contract dotted with no arrow.
- **Funds flows** are curved coloured arrows with a numbered badge (①②…) matching the flow
  table in the inspector and in Word.
- **Change highlight**: green outline and "NEW" tag; amber outline, "CHANGED" tag and
  "70% → 52.5%" label; red dashed ghost, strike-through and "REMOVED" tag. The tags sit on the
  top-left corner of a box and the jurisdiction pill on the top-right; labels are laid out by
  the script to avoid both. Keep the tag and pill at those corners and roughly that size.
- **Warning badge** (`n-warn`, "!") on the left edge of a box whose holdings don't add up.

---

## 5. `CHART_CSS`: one stylesheet for the canvas and every export

The chart's look is not in `<style>`. It lives in the JS constant `CHART_CSS` (around line
1320). The script injects it into `#chartStyle` and into every exported SVG, PNG and Word
diagram, so the chart looks the same everywhere. You may restyle the selectors inside it.
Rules:

- Keep it **self-contained**: no CSS variables from `:root`, no web fonts. An exported SVG
  opened alone has neither. Hard-code colours.
- Keep the **font stack** in the JS constant `FONT`. Label positions are measured in that font
  (`F_NAME`, `F_LBL`, … around line 1180). If you change sizes or weights, change those
  constants to match, or labels will overlap or float.
- Keep **box width** `NODE_W` (168). Heights are computed from wrapped text.
- Interactive-only selectors (`.ix .handle`, `.hit`, `.sel`) never appear in exports, so they
  can use any colour.

---

## 6. Things that need design attention

1. **The toolbar** floats over the canvas in three groups and wraps under about 1200px. Make
   the wrap look deliberate. The banner row below it says which step edits land in and must
   stay readable.
2. **The rail's step items** carry number, title, date, +/~/− counts and flow count. They are
   dense and could have more hierarchy.
3. **The inspector** is long on a step with many changes: the change sentences, the "Read as"
   selects, the funds-flow list. Give it section rhythm.
4. **The document view** (`#docView`) previews A4 sheets (`.sheet`). The preview should look
   like the Word file. Word itself is generated in code and is out of scope.
5. **The legend** (`#legend`) is a floating card with fold (`.lg-min`) and close (`.lg-x`)
   buttons; folded, it is a single `.lg-open` chip. Keep it compact.
6. **Empty state** (`#empty`): first impression for a new user, with two buttons.

---

## 7. Out of scope

The generated Word document's styles, the PNG resolution, the data model, the change-sentence
wording, keyboard shortcuts, and anything that changes how the chart is laid out.
House rules still hold: English UI, no external fonts or network calls (JSZip from cdnjs
for the Word download is the one exception), and the footer line "Reference tool only — not
legal advice. Runs entirely in your browser."
