# Deal Ledger — visual design brief

**File:** `JuraTools/corporate-tools/deal-ledger.html` (single file: HTML + `<style>` + one IIFE `<script>`)
**Accent:** corporate purple `#7c3aed` — this tool belongs to the corporate-tools collection.
**Scope of your pass:** everything inside `<style>`, plus the static markup in `<body>`. **Do not touch the `<script>`.**

---

## 1. What the tool is, so the design has something to be about

A lawyer puts people and companies on a map, gives each one an opening position — cash,
shares, title deeds, debts — and then draws the transactions between them. Value moves for
real: shares transfer, land changes hands, cash leaves. Every step is replayed from the
opening balances, so you can wind back to any point in the plan and see the world as it
stood. Each party gets a statement of account, and each Thai tax and fee lands on a named
person with the arithmetic shown.

Three feelings the interface should produce, in priority order:

1. **This adds up.** The tool's whole claim is that money cannot appear from nowhere. Numbers
   must align down their columns, totals must read as totals, and a negative balance must
   look like a problem without looking like a crash.
2. **I can see the shape of the deal.** The map is the centrepiece. Parties, who holds what
   in whom, and what moves on the selected step.
3. **The law is showing its working.** Every computed charge carries its basis and its
   citation. That text is the product, not decoration — it should be comfortable to read at
   length, not shrunk into a footnote.

Register: a practitioner's instrument. Quiet, dense, precise. Not a dashboard, not a
consumer app. Closer to Linear or a well-set legal opinion than to a SaaS marketing page.

---

## 2. Layout as it stands

```
topbar  54px   brand · breadcrumb · project name · save state · view tabs · actions
├─ Map view (grid: 250px | 1fr | 352px, full height, no page scroll)
│    left   #steps          the timeline — step 0 is the opening position
│    centre #canvas         SVG, pans and zooms
│    right  .inspector      three tabs: Detail · Position · Checks
├─ Statements view          scrolling page of .card, printable
├─ Tax & fees view          scrolling page of .card, printable
└─ Rates view               scrolling page of .card, editable rate tables
```

Two dialogs (`<dialog>`): the party editor and the transaction editor. Both are wide,
two-column, and dense. The transaction editor in particular is the hardest surface in the
tool and the one most worth your attention.

Below 900px the app hides itself and shows `.small-screen`. That is deliberate — this is a
laptop instrument. You may improve that card but do not try to make the map responsive.

---

## 3. The contract — rename or remove any of these and the tool breaks

### 3.1 Element IDs read by the script (38)

```
btn-blank  btn-export  btn-fit  btn-io  btn-new-entity  btn-new-txn  btn-reset
btn-sample  btn-show-own  btn-show-worth  btn-view-all  btn-zoom-in  btn-zoom-out
canvas  charges-sheet  dlg-entity  dlg-entity-body  dlg-entity-delete  dlg-entity-save
dlg-entity-title  dlg-io  dlg-txn  dlg-txn-body  dlg-txn-save  dlg-txn-status
dlg-txn-th  dlg-txn-title  file-import  ins-checks  ins-detail  ins-position
ledger-sheet  project-name  rules-sheet  save-state  steps  toast  zoom-readout
```

You may restyle these freely, move them in the DOM, and change their tag where it still
makes sense (`button` → `button`, not `button` → `div`). You may not rename or delete them.

### 3.2 `data-*` attributes the script binds to (47)

```
act  br  brf  ch  chf  chreset  close  db  dbf  e  eact  ekind  handle  hd  hdf
hdnew  hdnew-cancel  hdnew-kind  i  id  kind  landded  ld  ldf  ldn  lg  lgf
money  node  np  op  ot  otf  p  p-reset  rate  ratereset  row  rowf  set  sh
shf  step  t  tab  tact  view
```

Two that matter especially:

- **`data-money`** marks every field that gets live thousand separators as you type, driven
  by one delegated listener. If you add a money field, give it `data-money="1"` and
  `inputmode="decimal"`, and make it `type="text"` — never `type="number"`.
- **`data-close="dlg-…"`** is how any button dismisses a dialog.

### 3.3 State classes the script toggles

Only two are toggled directly — `active` and `show` — but a large set is **emitted inside
template strings** and must keep working as selectors:

| class | what it means | must stay visually distinct |
|---|---|---|
| `.active` | on `.viewtab`, `.tab`, `.step`, `.kind-btn`, `.tool-btn` | yes |
| `.on` | the pressed half of a `.seg` segmented control | yes |
| `.changed` | a field whose value has been overridden by hand | **yes — see §5** |
| `.dim` | a timeline step that sits after the point being viewed | yes |
| `.sel` / `.endpoint` | selected node / a node touched by the selected step | yes |
| `.pos` / `.neg` | money in / money out | yes, and must survive print |
| `.show` | the toast, visible | yes |
| `.accrued`-style pills | `.pill.p .pill.g .pill.a .pill.r .pill.b` | five distinguishable |
| `.flag.ok .flag.warn .flag.bad .flag.info` | timeline step badges | four distinguishable |
| `.callout-green .callout-amber .callout-red .callout-info .callout-purple` | five severities | yes |

`.pill` and `.flag` and `.callout` each carry the same five-way severity scale. Consider
giving the three families one shared set of tokens rather than three parallel palettes.

### 3.4 SVG classes the canvas renderer emits

```
node  node.company  node.person  node.external  node.sel  node.endpoint
node-box  node-name  node-th  node-kind  node-worth
own-line  own-label  own-label-bg
leg-line  leg-label  leg-label-bg
handle  link-preview  empty-canvas  empty-canvas-sub
```

The renderer writes `stroke` and `fill` **inline** on `.leg-line`, `.leg-label` and
`.node-worth` from a colour set in the JS (`LEG_TYPES[].color`), so those specific colours
are the one place your palette cannot reach from CSS alone. If you change the palette, tell
me the five replacement hex values for cash / shares / land / debt / neutral and I will
update the array — do not edit it yourself.

`.handle` is `opacity:0` until `.node:hover`. It is the drag-to-connect affordance and it is
currently too easy to miss; making it discoverable without making it noisy is a real
problem worth solving.

---

## 4. What is already decided and should not be undone

- **English is primary, Thai is the gloss.** Every label reads as English with a smaller,
  muted Thai term beside or beneath it (`.th`, and `.th.subtle` inside section titles). Keep
  that hierarchy. Thai needs `"Noto Sans Thai"` in the stack and a touch more line-height
  than the Latin around it — the current stack appends it; check it never falls back.
- **`font-variant-numeric: tabular-nums`** on every number input, `.num` cell and amount
  readout. Non-negotiable: whole tables are read by scanning a column.
- **Nothing is destroyed silently.** Warnings are amber callouts, never disabled buttons.
- **No external fonts, no CDN, no network.** The tool must work opened from disk.
- **Print.** Statements and Tax & fees are real deliverables. The `@media print` block hides
  the chrome and sets `break-inside: avoid` on cards. Please test it — printing is a first
  class output here, not an afterthought.

---

## 5. `.changed` — the one interaction pattern to get right

Every computed figure in this tool can be overridden by hand, and every override can be put
back. The mechanics:

- The reset control `button.ovr` (a `↻`) is **always in the DOM**, on every overridable row.
- Its interactivity comes purely from the parent carrying `.changed`.
- On a row **without** `.changed` it must read as inert: `cursor:default`, no hover, no
  border, no colour. If a plain row looks even slightly clickable, every row reads as dirty
  and the signal is gone.
- On a row **with** `.changed`, both the `↻` and a small "manual" tag light up amber. The
  tag is currently generated by `.changed>span:first-child::after` — a CSS pseudo-element,
  so it is entirely yours to redesign.

This is the most important small pattern in the file. It appears on the Rates page, on every
charge, and on the dividend panel.

---

## 6. Where the current design is weakest

Ranked. You do not have to fix all of them, but these are where effort pays.

1. **The transaction editor (`#dlg-txn-body`).** A kind picker of fourteen cards, then a
   two-column body: the deal on the left, the generated legs and charges on the right. It
   works but it reads as three stacked walls. The relationship — *fill the left, the right
   fills itself, and you may then edit the right by hand* — is the whole idea and is not
   currently visible. Consider making the two columns look like cause and effect.
2. **`.leg-card` and `.charge-card` density.** These repeat many times in a narrow column.
   They currently differ from each other only by content. A charge is money leaving someone;
   a leg is value moving between two parties. They could read as different objects.
3. **The right inspector at 352px.** Tables, callouts, citations and the `.tl33` timeline all
   compete. Vertical rhythm there is the difference between "dense" and "cramped".
4. **`.tl33`, the three-months-either-side widget.** A bar with a window, a centre mark for
   the income date, and red marks where the holding was broken. It is the single most
   distinctive thing the tool does and it currently looks like a progress bar. It should look
   like a finding.
5. **The timeline rail.** Nine steps already crowd it; a real matter will have thirty. Step
   number, label, date, parties, and up to three badges per row. Needs an information
   hierarchy rather than five equal lines.
6. **Canvas legibility at 70–80% zoom**, which is where a real map sits. Node text is four
   lines in a 164×78 box; ownership percentages sit in small chips on the edges. Check it
   actually reads.
7. **Empty states.** A blank map says "No parties yet" in SVG text. First run should invite
   the first action, not report an absence.

---

## 7. Things you may change freely

Colour tokens, type scale, spacing scale, radii, shadows, borders, the segmented controls,
the dialog chrome, card and callout styling, table styling, the toast, the topbar
composition, the print sheet, and any static markup in `<body>` that is not in §3.

Adding new CSS classes is fine. Adding new markup inside the four `#…-sheet` containers or
inside `#steps`, `#ins-*`, `#dlg-*-body` is **not** — those are rewritten wholesale by the
script on every paint and anything you put there will vanish.

---

## 8. How to check you have not broken it

1. Open the file, click **Load example** — nine steps, nine parties.
2. Click each timeline step; the map should draw coloured legs for that step and dim the
   later ones.
3. Step 6 → **Checks** tab: a green verdict with the `.tl33` window, and an amber legal
   reserve note.
4. Double-click the Quarry node: the party editor with a segmented type control, opening
   balances, and a five-row cap table.
5. **Rates** view: edit any rate, confirm the row turns `.changed` and `↻` puts it back.
6. **Statements** view → print preview. Columns must still align and cards must not split.
7. Console clean throughout.
