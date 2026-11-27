import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { addCustomField, removeCustomField, customKey, customFieldsOf, fieldOptions, fieldLabel, isMultilineField, customUsage, FIELD_TYPES } from '../../extension/lib/fields.js';
import { exportTemplate, exportTemplateJson, importTemplate, bundleFileName, bytesToBase64, base64ToBytes, makeSource, uniqueName, BUNDLE_FORMAT } from '../../extension/lib/share.js';
import { layoutPage, fieldValue } from '../../extension/lib/layout.js';
import { computeInvoice } from '../../extension/lib/gst.js';
import { buildDocx } from '../../extension/lib/docx.js';

const fx = (f) => new URL('../fixtures/' + f, import.meta.url);
const measure = (t, size, bold) => String(t).length * size * (bold ? 0.6 : 0.5);
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
let n = 0; const uid = () => 'id' + (++n);

function makeTpl() {
  const t = { id: 'orig', name: 'Tally PO', kind: 'pdf', pages: [{ width: 595.28, height: 841.89, img: PNG }], rects: [], logo: null,
    seller: { name: 'IAM', address: 'Chennai', gstin: '33ABCDE1234F1Z5', state: '33' }, pattern: 'PO/{FY}/{SEQ:4}', counter: 7, gstRate: 18, dueDays: 30, createdAt: 1 };
  const buyer = addCustomField(t, 'Buyer name'), addr = addCustomField(t, 'Buyer address', true), pan = addCustomField(t, 'PAN');
  t.rects.push({ id: 'r1', page: 0, x: 0.1, y: 0.1, w: 0.5, h: 0.03, type: buyer.key, cover: true, fontSize: 11, bold: true, align: 'left' },
    { id: 'r2', page: 0, x: 0.1, y: 0.14, w: 0.5, h: 0.06, type: addr.key, cover: true, fontSize: 9, align: 'left' },
    { id: 'r3', page: 0, x: 0.6, y: 0.1, w: 0.3, h: 0.03, type: pan.key, cover: false, fontSize: 10, align: 'right' },
    { id: 'r4', page: 0, x: 0.6, y: 0.2, w: 0.3, h: 0.03, type: 'invoice_no', cover: true, fontSize: 10 });
  return t;
}

test('custom fields: keys, dedupe, labels, options, multiline, removal', () => {
  const t = { rects: [] };
  assert.deepEqual(customFieldsOf({}), []); // old templates
  const a = addCustomField(t, '  Buyer   name ');
  assert.deepEqual(a, { key: 'cf_buyer_name', label: 'Buyer name', multiline: false });
  assert.equal(addCustomField(t, 'BUYER NAME'), a, 'same label (case-insensitive) returns existing');
  assert.equal(addCustomField(t, 'Buyer-name!').key, 'cf_buyer_name_2', 'colliding slug gets suffix');
  assert.equal(addCustomField(t, 'வாங்குபவர்').key, 'cf_field');
  assert.throws(() => addCustomField(t, '   '), /field name/);
  assert.equal(customKey('Voucher No.', []), 'cf_voucher_no');
  const opts = fieldOptions(t);
  assert.equal(opts.length, FIELD_TYPES.length + 3); assert.equal(opts.at(-3).id, 'cf_buyer_name');
  assert.equal(fieldLabel(t, 'cf_buyer_name'), 'Buyer name'); assert.equal(fieldLabel(t, 'client_name'), 'Client name');
  assert.equal(fieldLabel(t, 'cf_gone_field'), 'gone field');
  addCustomField(t, 'Consignee', true);
  assert.equal(isMultilineField(t, 'cf_consignee'), true); assert.equal(isMultilineField(t, 'cf_buyer_name'), false); assert.equal(isMultilineField(t, 'notes'), true);
  t.rects.push({ id: 'x', type: 'cf_consignee' }, { id: 'y', type: 'cf_consignee' }, { id: 'z', type: 'date' });
  assert.equal(customUsage(t, 'cf_consignee'), 2);
  assert.equal(removeCustomField(t, 'cf_consignee'), 2);
  assert.deepEqual(t.rects.map((r) => r.id), ['z']); assert.ok(!t.customFields.some((c) => c.key === 'cf_consignee'));
});

test('custom fields: values flow through layout like built-ins (wrap, align, cover)', () => {
  const t = makeTpl(), inv = { fields: { cf_buyer_name: 'Acme Buyer Pvt Ltd', cf_buyer_address: 'Plot 4, SIPCOT\nHosur 635126', cf_pan: 'AAACA1234B', invoice_no: 'PO-1' }, items: [] };
  const calc = computeInvoice([], '33', '33');
  assert.equal(fieldValue('cf_buyer_name', {}, inv, calc), 'Acme Buyer Pvt Ltd');
  assert.equal(fieldValue('cf_pan', {}, { fields: {} }, calc), '');
  const ops = layoutPage(t.pages[0], t.rects, inv, calc, measure, null);
  const texts = ops.filter((o) => o.t === 'text');
  assert.deepEqual(texts.map((o) => o.text), ['Acme Buyer Pvt Ltd', 'Plot 4, SIPCOT', 'Hosur 635126', 'AAACA1234B', 'PO-1']);
  assert.equal(texts[0].bold, true); assert.equal(texts[3].align, 'right');
  assert.equal(ops.filter((o) => o.t === 'rect').length, 3, 'cover:false PAN box has no white-out');
});

test('custom fields: stamped into a real PDF (pdf-lib + pdftotext) and DOCX', async () => {
  const t = makeTpl(), inv = { fields: { cf_buyer_name: 'Acme Buyer Pvt Ltd', cf_buyer_address: 'Plot 4 SIPCOT Hosur', cf_pan: 'AAACA1234B', invoice_no: 'PO-1' }, items: [] };
  const ops = layoutPage(t.pages[0], t.rects, inv, computeInvoice([], '33', '33'), measure, null);
  // Same coordinate transform as extension/lib/export.js buildPdf (top-left ops -> PDF bottom-left).
  const doc = await PDFDocument.create(), H = 841.89, page = doc.addPage([595.28, H]);
  const font = await doc.embedFont('Helvetica');
  for (const o of ops) if (o.t === 'text') page.drawText(o.text, { x: o.x, y: H - o.y - o.size * 0.8, size: o.size, font });
  const dir = mkdtempSync(path.join(tmpdir(), 'itf-u-')), pdf = path.join(dir, 'cf.pdf'); writeFileSync(pdf, await doc.save());
  const txt = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' });
  for (const s of ['Acme Buyer Pvt Ltd', 'Plot 4 SIPCOT Hosur', 'AAACA1234B', 'PO-1']) assert.ok(txt.includes(s), 'PDF missing ' + s);
  const docx = path.join(dir, 'cf.docx');
  writeFileSync(docx, buildDocx([{ width: 595.28, height: H, png: base64ToBytes(PNG.split(',')[1]), ops }], 'PO'));
  const xml = execFileSync('unzip', ['-p', docx, 'word/document.xml'], { encoding: 'utf8' });
  for (const s of ['Acme Buyer Pvt Ltd', 'AAACA1234B']) assert.ok(xml.includes(s), 'DOCX missing ' + s);
});

test('base64 helpers round-trip arbitrary and large bytes', () => {
  const b = new Uint8Array(200000); for (let i = 0; i < b.length; i++) b[i] = (i * 31 + 7) & 255;
  assert.deepEqual(base64ToBytes(bytesToBase64(b)), b);
  assert.deepEqual(base64ToBytes(bytesToBase64(new Uint8Array())), new Uint8Array());
});

for (const [kind, file] of [['pdf', 'sample-invoice.pdf'], ['docx', 'sample-invoice.docx']]) {
  test(`export/import round-trip (${kind}): fields, rects, custom defs, seller, source bytes; fresh store`, () => {
    const bytes = new Uint8Array(readFileSync(fx(file)));
    const t = { ...makeTpl(), kind, source: makeSource(file, kind, bytes) };
    const json = exportTemplateJson(t, new Date('2026-11-27T00:00:00Z'));
    assert.equal(bundleFileName(t), 'tally-po.invoice-template.json');
    const b = JSON.parse(json); assert.equal(b.format, BUNDLE_FORMAT); assert.equal(b.version, 1); assert.equal(b.template.counter, undefined);
    // "fresh store": in-memory Map standing in for IndexedDB in another browser
    const store = new Map();
    const imp = importTemplate(json, { uid, now: () => 42, existingNames: [...store.values()].map((x) => x.name) }); store.set(imp.id, imp);
    assert.notEqual(imp.id, t.id); assert.equal(imp.name, 'Tally PO'); assert.equal(imp.kind, kind);
    assert.deepEqual(imp.customFields, t.customFields);
    assert.deepEqual(imp.rects, t.rects.map((r) => ({ bold: false, align: 'left', ...r })));
    assert.deepEqual(imp.pages, t.pages); assert.deepEqual(imp.seller, t.seller);
    assert.equal(imp.pattern, t.pattern); assert.equal(imp.gstRate, 18); assert.equal(imp.dueDays, 30); assert.equal(imp.counter, null);
    assert.deepEqual(base64ToBytes(imp.source.data), bytes, 'source bytes identical');
    assert.equal(imp.source.name, file); assert.equal(imp.source.size, bytes.length);
    // importing the same bundle again never overwrites: new id + unique name
    const again = importTemplate(json, { uid, existingNames: [...store.values()].map((x) => x.name) }); store.set(again.id, again);
    assert.equal(store.size, 2); assert.equal(again.name, 'Tally PO (2)'); assert.notEqual(again.id, imp.id);
  });
}

test('import: legacy templates (no source/customFields) export fine; bundle with only source is accepted', () => {
  const legacy = { id: 'L', name: 'Old', kind: 'pdf', pages: [{ width: 100, height: 100, img: PNG }], rects: [{ id: 'a', page: 0, x: 0, y: 0, w: 1, h: 0.1, type: 'custom', text: 'Hi' }], seller: { name: 'S', address: '', gstin: '', state: '' }, pattern: 'X{SEQ:2}', counter: 3, gstRate: 5, dueDays: 0 };
  const imp = importTemplate(exportTemplate(legacy), { uid });
  assert.deepEqual(imp.customFields, []); assert.equal(imp.source, null); assert.equal(imp.rects[0].text, 'Hi'); assert.equal(imp.dueDays, 0);
  const pdf = new Uint8Array(readFileSync(fx('sample-invoice.pdf')));
  const onlySrc = exportTemplate({ ...legacy, pages: [], rects: [], source: makeSource('a.pdf', 'pdf', pdf) });
  assert.equal(importTemplate(onlySrc, { uid }).pages.length, 0, 'caller renders pages from source');
});

test('import: clear errors for invalid bundles', () => {
  const good = exportTemplate(makeTpl());
  const bad = (mut, re) => { const b = structuredClone(good); mut(b); assert.throws(() => importTemplate(b, { uid }), re); };
  assert.throws(() => importTemplate('{nope', { uid }), /not valid JSON/);
  assert.throws(() => importTemplate('[]', { uid }), /JSON object/);
  bad((b) => { b.format = 'other'; }, /not an Invoice Template Filler/);
  bad((b) => { b.version = 99; }, /newer version/);
  bad((b) => { delete b.version; }, /format version/);
  bad((b) => { b.template.name = ' '; }, /name is missing/);
  bad((b) => { b.template.kind = 'xls'; }, /kind/);
  bad((b) => { b.template.pages = []; }, /no pages and no source/);
  bad((b) => { b.template.pages[0].img = 'javascript:alert(1)'; }, /page 1 is malformed/);
  bad((b) => { b.template.rects[0].x = 5; }, /bad "x"/);
  bad((b) => { b.template.rects[0].type = 'cf_unknown'; }, /unknown field/);
  bad((b) => { b.template.rects[0].page = 3; }, /missing page/);
  bad((b) => { b.template.customFields.push({ ...b.template.customFields[0] }); }, /duplicate custom field/);
  bad((b) => { b.template.customFields[0].key = 'buyer'; }, /key "buyer" is invalid/);
  bad((b) => { b.template.source = { name: 'x.pdf', data: bytesToBase64(new TextEncoder().encode('hello')) }; }, /not a PDF/);
  bad((b) => { b.template.source = { name: 'x.pdf', data: '!!!' }; }, /not valid base64/);
});
test('uniqueName', () => { assert.equal(uniqueName('A', []), 'A'); assert.equal(uniqueName('A', ['a', 'A (2)']), 'A (3)'); });
