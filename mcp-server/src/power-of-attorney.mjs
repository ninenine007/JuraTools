/* หนังสือมอบอำนาจให้ฟ้องคดี · Power of attorney to sue — three forms: "th" (the firm's
   current Thai form, the default), "thEn" (Thai–English) and "legacy" (2024).
   The browser tool ../document-automation/power-of-attorney.html is the source of
   truth. This module runs its engine (src/pwa-engine.cjs) on its data
   (templates/power-of-attorney.json), both copied verbatim by
   `npm run sync-templates`, so a document produced here and one exported there
   are the same document. The engine also owns the input mapping (fromInput),
   the stamp duty and the report — nothing is re-implemented here. */
import JSZip from 'jszip';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const PWAEngine = require('./pwa-engine.cjs');
const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'power-of-attorney.json');

let loaded = null;
export async function loadPwa() {
  if (!loaded) loaded = JSON.parse(await readFile(DATA, 'utf8'));
  return loaded;
}

/* A change of wording that cannot be carried out stops the job: the caller is
   told which words are not there and what the part says, and can call again. */
function checkEdits(r) {
  if (!r.report.editErrors.length) return;
  const e = new Error(r.report.editErrors.join('\n') + '\nNothing was made.');
  e.input = true;
  throw e;
}

/* input: the MCP tool's arguments (English keys). */
export async function buildPowerOfAttorney(input) {
  const D = await loadPwa();
  const state = PWAEngine.fromInput(input);
  const r = PWAEngine.build(D, state);
  checkEdits(r);
  if (r.leftover.length) throw new Error('template markers left in the document: ' + r.leftover.join(' '));
  const zip = await JSZip.loadAsync(r.state.form === 'legacy' ? D.tpl : D.forms[r.state.form].tpl, { base64: true });
  zip.file('word/document.xml', r.xml);
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { buffer, xml: r.xml, state: r.state, derived: r.derived, parts: r.parts, report: r.report, fileName: PWAEngine.fileName(state) };
}

const dutyOf = d => ({ scheduleItem: d.item, attorneys: d.attorneys, principals: d.principals, computedBaht: d.auto, printed: d.amount,
  overridden: d.overridden, calculation: d.formula, perPrincipal: d.lines });
const editedOf = parts => parts.filter(p => p.edited)
  .map(p => ({ part: p.part, label: p.label, before: p.before, after: p.text, removed: !!p.removed }));

/* The MCP tool's work, shared by every server that runs this module (the
   firm's Python MCP server runs it through Node): the document, its file name,
   the stamp duty and what the lawyer must be told. */
export async function powerOfAttorneyJob(args) {
  const r = await buildPowerOfAttorney(args);
  return {
    baseName: (args.fileName && String(args.fileName).trim()) || r.fileName.replace(/\.docx$/, ''),
    buffer: r.buffer,
    fileSizeKB: Math.round(r.buffer.length / 1024),
    stamp: r.derived.stamp,
    form: r.state.form,
    stampDuty: dutyOf(r.derived.stamp),
    editedParts: editedOf(r.parts),
    report: r.report
  };
}

/* The same document as text, part by part, and no file: what to quote from when
   the wording is to be changed, and what to show the lawyer before printing. */
export async function powerOfAttorneyTextJob(args) {
  const r = PWAEngine.build(await loadPwa(), PWAEngine.fromInput(args));
  checkEdits(r);
  return {
    form: r.state.form,
    parts: r.parts.map(p => ({ part: p.part, label: p.label, text: p.text, edited: p.edited, removed: !!p.removed })),
    editedParts: editedOf(r.parts),
    stampDuty: dutyOf(r.derived.stamp),
    report: r.report
  };
}
