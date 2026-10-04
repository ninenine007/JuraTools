# Thai Writing Review — design brief

## 1. What the tool is

A reviewer's instrument for Thai legal drafts. The user pastes a draft; each paragraph is
checked against eight criteria from the house writing guides and given a verdict —
**Good / Fair / Revise (ดี / พอใช้ / ต้องแก้)**. Prescribed-wording rules run in the browser
as the user types and are highlighted in the text; six paragraph criteria and one
whole-document criterion are judged by TypeSafe Jev when the user clicks "Check with the
model", using a token pasted for the session. The user can give their own verdict on any
paragraph; those verdicts (and past ones imported from Excel) teach the tool how the user
weighs the criteria.

Single self-contained HTML file, vanilla JS in two scripts (a pure engine
`<script id="writing-review-core">` and the UI IIFE), no build step. Unlike every other
JuraTools page it makes one kind of network call — the model check, through a relay —
and the UI must keep saying so plainly (the amber callout in step 2, the hero line, the footer).

## 2. Page structure

```
nav.nav                         breadcrumb + ← All tools
header.hero                     H1, Thai line, scope paragraph, .hero-links
main.workspace                  2 columns ≥1020px, 1 column below
  .entry-area
    section#textCard            step 1: #genreSeg, textarea#text, #paraCount, #btnExample
    section#modelCard           step 2: #token, #btnShowToken, #btnForgetToken, #btnRun, #runStatus,
                                        privacy callout, details#relayBox > .auto-field#relayField
    section#reviewCard          step 3: #paras (one article.para per paragraph, rendered by JS)
  aside.summary-panel           sticky on desktop
    section#overallCard         #overall (verdict + basis), table#criteria (8 rows)
    section#learnCard           #learning (rendered by JS), details#importBox
.actions-row                    #btnCopy, #btnReset
footer.footer
```

Each `article.para` (all rendered by JS): `.para-head` (¶ number, the tool's verdict chip,
`.yours` button group) → `p.para-text` with `<mark>` per rule finding → `.crit-strip` of seven
`.crit-chip` → `ul.findings` → `.para-note` lines.

## 3. Locked contract

**IDs read or written by JS** — keep every one, on an element of the same kind:
`genreSeg`, `text`, `paraCount`, `btnExample`, `token` (an `<input>` whose `type` JS flips between
`password` and `text`), `btnShowToken`, `btnForgetToken`, `btnRun`, `runStatus`, `relayField`,
`relay`, `relayReset`, `paras`, `overall`, `criteria` (a `<table>`), `learning`, `importText`,
`btnImport`, `importFile` (hidden file input, opened by a `<label for>`), `importReport`,
`btnCopy`, `btnReset`, `reviewCard`, `textCard`, `modelCard`, `learnCard`.
Rendered inside `#learning` by JS: `useLearned` (checkbox), `useLearnedField`, `useLearnedReset`,
`btnScoreWaiting`, `btnExportLearning`, `btnClearLearning`.
`<script id="writing-review-core">` must stay a separate script with that id — the tests load it.

**Structural `data-` attributes**

| Attribute | On | Meaning |
|---|---|---|
| `data-genre` | `.seg` buttons in `#genreSeg` | `formal` or `judgment` |
| `data-key` | `article.para`, verdict buttons | the paragraph's identity (genre + text) |
| `data-verdict` | buttons in `.yours` | `good` / `fair` / `revise` — clicks are delegated from `#paras` |
| `data-dismiss` | `.x` buttons in `ul.findings` | dismisses one rule finding |
| `data-criterion` | `tr` in `#criteria` | criterion id |

**State classes JS toggles**

| Class | Applied to | Means |
|---|---|---|
| `.on` | `#genreSeg .seg`, `.yours button` | selected |
| `.v-good` `.v-fair` `.v-revise` `.v-none` | `.verdict` | verdict colour; `none` = not yet |
| `.s-good` `.s-fair` `.s-revise` | `.crit-chip` | one criterion's state |
| `.sev-error` `.sev-style` `.sev-check` `.sev-hint` | `mark`, `.sev` | rule finding severity (`.sev-cue` also exists) |
| `.changed` | `.auto-field` (`#relayField`, `#useLearnedField`) | user override in force — only then is the `↻` `.reset-auto` visible and clickable |
| `.copied` | `#btnCopy` | transient, ~1.3 s |
| `.err` | `#runStatus` | the last run failed |

The `↻` buttons are always in the DOM; visibility comes purely from the parent's `.changed`.

## 4. Free to change

Colours, type scale, spacing, radii, shadows, the gradient wash, icons, the hero copy layout,
the look of the verdict chips and criteria chips, breakpoints, and the order of cards within
the right-hand panel.

## 5. Worth preserving

- **The verdict words appear in English and Thai together** (`Revise · ต้องแก้`): the user
  thinks in ดี / พอใช้ / ต้องแก้, the house UI is English.
- **The rule highlights sit in the text itself**, not only in the list below — the point is to
  see the fault where it is.
- **The privacy callout stays next to the Run button**, unmissable: this is the only JuraTools
  page that sends text out.
- **The token field is a password field with Show/Forget**, and nothing implies it is saved.
- **The summary panel is sticky on desktop** so the overall verdict stays visible while scrolling
  a long draft; it sits at `top:66px` because the nav is 52px.
- **"Agrees with you: x% learned · y% default"** must stay readable: it is how the user judges
  whether the learning is working.
