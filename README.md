# JuraTools

Kornrawee, a law and study enthusiast, has compiled a collection of web-based utility tools for his personal use and that of his friends.

Every tool is a single self-contained HTML file that runs entirely in the browser — no build step, no server, no data sent anywhere.

## Structure

Tools are grouped into collections, each with its own hub page:

| Folder | Collection |
|---|---|
| `date-time-tools/` | Date & Time Tools for Legal — GM notices (CCC s.1175), corporate date wheel (interactive, with the paper wheel as a PDF), CCC time & deadline counting (§§193/2–193/8, incl. working days), chronology & intervals, recurring deadlines, clear days |
| `corporate-tools/` | Corporate Tools for Legal — step plan studio (restructuring step plans → Word), deal ledger (transactions replayed, statements per party, tax and fees), shareholder voting, share certificates, share register book, share transfer instrument, incorporation wizard, dividends & legal reserve, CorpDesk share register workbench, instrument checklists |
| `tax-tools/` | Thai Tax Tools — personal income tax, share transfer & swap tax (CIT/WHT on moving shares between companies), land sale tax comparison, stamp duty, withholding tax |
| `labour-tools/` | Thai Labour Law Tools — termination payment suite on shared `labour-core.js`/`.css` |
| `finance-tools/` | Finance Tools — time value of money (PV, FV, NPV, PMT) on an interactive cash-flow timeline |
| `document-automation/` | Document Automation (formerly Litigation Tools; `litigation-tools/` now only redirects) — the firm's documents filled from what changes and exported as Word: the Attorney Appointment (ใบแต่งทนายความ, form ๙), the Power of Attorney to Sue (หนังสือมอบอำนาจให้ฟ้องคดี), and the Certified ID Copy (สำเนาบัตรประชาชน รับรองสำเนาถูกต้อง) as an A4 Word .docx; and Form อ.ส.4 — the Revenue Department's own form for paying stamp duty in cash, for share transfer instruments only, filled as an editable PDF; the Stamp Receipt Splitter (แยกใบเสร็จ ภ.ส.1ง) — cuts stamp-duty receipts out of a scan, sorts them by document number, and exports a PDF or ZIP; and the Scan Cropper (ตัดภาพจากไฟล์สแกน) — PDF pages to images, pieces cropped and straightened, cards at real size on A4 Word; each build lives in `_build/` |
| `corpus-tools/` | Corpus Tools — Contract Concordance (KWIC, clause library, collocations, wordlist) over a corpus built locally from your own contracts |
| `knowledge-base/` | Knowledge Base — reference pages: the company registration document map (แผนที่เอกสารทะเบียนบริษัท), linking events, data items and DBD/company documents; and stapler & staple matching (ตาราง Matching เครื่องเย็บและลวดเย็บ), with a quiz |
| `utilities/` | Utilities — PDF organizer & search (merge, split, highlight, Thai-aware search; built from `_build/pdf-organizer/`), PDF compressor for scans (built from `_build/pdf-compressor/`), Thai line formatting, baht text, text sanitizer, subtitle converter, pro-rata allocation, rounding lab, percentages |
| `tools/` | Local scripts — `srv-to-paragraphs`, and `contract-corpus` (the Python pipeline that builds the corpus file for Corpus Tools) |
| `mcp-server/` | MCP server exposing the document generators as callable tools — the browser tools stay the source of truth and their templates are extracted from them by `scripts/extract-templates.mjs` |

Standalone tools (`ccc-default-interest.html`, `intestate-succession.html`, `copywork.html`, `marginalia.html`, `thai-writing-review.html`) live at the root next to `index.html`.

`thai-writing-review.html` is the one tool that sends data out: its rule checks run in the browser like everything else, but its model check sends each paragraph to TypeSafe (api.typesafe.ai) with a token the user pastes for the session. TypeSafe refuses browser calls, so the request goes through a pass-through relay (`/typesafe/v1/systemone` on the juraxjk-legal-doc-mcp Render service) that answers only this site and `localhost:8788`, and stores nothing.

Old root-level tool URLs redirect to their new locations via `404.html` on GitHub Pages.
