// Shareable template bundles: one self-contained JSON file (pages, marked boxes, custom fields, seller defaults,
// logo and — when available — the original PDF/DOCX bytes as base64). Pure functions: no DOM, no IndexedDB.
import { APP_NAME, APP_VERSION } from './config.js';
import { FIELD, isCustomKey, CF_PREFIX } from './fields.js';

export const BUNDLE_FORMAT = 'invoice-template-filler.template';
export const BUNDLE_VERSION = 1;
export const BUNDLE_EXT = '.invoice-template.json';
const MIME = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64ToBytes(b64) {
  const s = atob(String(b64).replace(/\s+/g, '')), u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}
/** Source-file record stored on a template at import time. */
export function makeSource(name, kind, bytes) {
  return { name: String(name || `template.${kind}`), mime: MIME[kind] || 'application/octet-stream', kind, size: bytes.byteLength ?? bytes.length, data: bytesToBase64(bytes) };
}
export const slugify = (s) => String(s || 'template').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'template';
export const bundleFileName = (tpl) => slugify(tpl.name) + BUNDLE_EXT;

/** Template -> plain JSON-able bundle. The invoice counter is intentionally not shared (recipient starts at 1). */
export function exportTemplate(tpl, now = new Date()) {
  const t = structuredClone(tpl);
  return {
    format: BUNDLE_FORMAT, version: BUNDLE_VERSION, app: APP_NAME, appVersion: APP_VERSION, exportedAt: now.toISOString(),
    template: {
      name: t.name, kind: t.kind, source: t.source || null, pages: t.pages, rects: t.rects || [], customFields: t.customFields || [],
      logo: t.logo || null, seller: t.seller || { name: '', address: '', gstin: '', state: '' },
      pattern: t.pattern || 'INV/{FY}/{SEQ:4}', gstRate: t.gstRate ?? 18, dueDays: t.dueDays ?? 15,
    },
  };
}
export const exportTemplateJson = (tpl, now) => JSON.stringify(exportTemplate(tpl, now));

const fail = (m) => { throw new Error('Invalid template file: ' + m); };
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const str = (v, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');
const isImg = (v) => typeof v === 'string' && /^data:image\/(png|jpeg);base64,/.test(v);

/**
 * Validates a bundle (string or object) and returns a NEW template object with a fresh id.
 * opts: { uid: () => string, now: () => number, existingNames: string[] }.
 * `pages` may be empty only when `source` is present (caller must render pages from source).
 */
export function importTemplate(input, { uid, now = Date.now, existingNames = [] } = {}) {
  let b = input;
  if (typeof input === 'string') { try { b = JSON.parse(input); } catch { fail('not valid JSON'); } }
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail('expected a JSON object');
  if (b.format !== BUNDLE_FORMAT) fail('this is not an Invoice Template Filler template export');
  if (!Number.isInteger(b.version) || b.version < 1) fail('missing format version');
  if (b.version > BUNDLE_VERSION) fail(`made by a newer version (v${b.version}); please update the extension`);
  const t = b.template; if (!t || typeof t !== 'object') fail('missing "template"');
  const name = str(t.name, 120).trim(); if (!name) fail('template name is missing');
  if (!['pdf', 'docx'].includes(t.kind)) fail('kind must be "pdf" or "docx"');

  let source = null;
  if (t.source != null) {
    const s = t.source; if (typeof s !== 'object' || typeof s.data !== 'string' || !s.data) fail('source file is malformed');
    let bytes; try { bytes = base64ToBytes(s.data); } catch { fail('source file bytes are not valid base64'); }
    const head = String.fromCharCode(...bytes.subarray(0, 4));
    if (t.kind === 'pdf' && head !== '%PDF') fail('source file is not a PDF');
    if (t.kind === 'docx' && head.slice(0, 2) !== 'PK') fail('source file is not a DOCX');
    source = { name: str(s.name, 200) || `template.${t.kind}`, mime: MIME[t.kind], kind: t.kind, size: bytes.length, data: bytesToBase64(bytes) };
  }

  const pages = Array.isArray(t.pages) ? t.pages : fail('"pages" must be an array');
  if (pages.length > 10) fail('too many pages (max 10)');
  pages.forEach((p, i) => { if (!p || !num(p.width) || !num(p.height) || p.width <= 0 || p.height <= 0 || !isImg(p.img)) fail(`page ${i + 1} is malformed`); });
  if (!pages.length && !source) fail('no pages and no source file');

  const customFields = [], keys = new Set();
  for (const c of Array.isArray(t.customFields) ? t.customFields : []) {
    const key = str(c?.key, 80), label = str(c?.label, 60).trim();
    if (!isCustomKey(key) || key.length <= CF_PREFIX.length || !/^[\w-]+$/.test(key)) fail(`custom field key "${key}" is invalid`);
    if (!label) fail(`custom field "${key}" has no label`);
    if (keys.has(key)) fail(`duplicate custom field "${key}"`);
    keys.add(key); customFields.push({ key, label, multiline: !!c.multiline });
  }

  const rects = [], ids = new Set(), maxPage = Math.max(1, pages.length) - 1;
  for (const [i, r] of (Array.isArray(t.rects) ? t.rects : fail('"rects" must be an array')).entries()) {
    if (!r || typeof r !== 'object') fail(`field box ${i + 1} is malformed`);
    for (const k of ['x', 'y', 'w', 'h']) if (!num(r[k]) || r[k] < -0.01 || r[k] > 1.01) fail(`field box ${i + 1} has a bad "${k}"`);
    const type = str(r.type, 80);
    if (!FIELD[type] && !keys.has(type)) fail(`field box ${i + 1} uses unknown field "${type}"`);
    const page = Number.isInteger(r.page) ? r.page : 0;
    if (page < 0 || (pages.length && page > maxPage)) fail(`field box ${i + 1} is on a missing page`);
    let id = str(r.id, 40) || uid(); while (ids.has(id)) id = uid(); ids.add(id);
    const out = { id, page, x: r.x, y: r.y, w: r.w, h: r.h, type, cover: r.cover !== false, bold: !!r.bold,
      fontSize: num(r.fontSize) ? Math.min(72, Math.max(4, r.fontSize)) : 10, align: ['left', 'center', 'right'].includes(r.align) ? r.align : 'left' };
    if (typeof r.text === 'string') out.text = r.text.slice(0, 2000);
    if (r.header === false) out.header = false;
    rects.push(out);
  }

  const s = t.seller || {};
  return {
    id: uid(), name: uniqueName(name, existingNames), kind: t.kind, source, pages: pages.map((p) => ({ width: p.width, height: p.height, img: p.img })),
    rects, customFields, logo: isImg(t.logo) ? t.logo : null,
    seller: { name: str(s.name, 200), address: str(s.address), gstin: str(s.gstin, 15).toUpperCase(), state: str(s.state, 2) },
    pattern: str(t.pattern, 80) || 'INV/{FY}/{SEQ:4}', counter: null,
    gstRate: num(t.gstRate) ? t.gstRate : 18, dueDays: Number.isInteger(t.dueDays) && t.dueDays >= 0 ? t.dueDays : 15,
    createdAt: now(), importedAt: now(),
  };
}
export function uniqueName(name, existing = []) {
  const taken = new Set(existing.map((n) => String(n).toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) { const c = `${name} (${n})`; if (!taken.has(c.toLowerCase())) return c; }
}
