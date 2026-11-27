// E2E: template-level custom fields (Buyer name …) through Mark fields → New invoice → preview/PDF/DOCX/History,
// then Export template → Import into a FRESH browser profile → identical template → fill + export again.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(new URL('../..', import.meta.url).pathname), ext = path.join(root, 'extension');
const fx = (f) => path.join(root, 'tests/fixtures', f), VER = path.join(root, 'verify'), OUT = path.join(root, 'tests/out/custom-share');
mkdirSync(VER, { recursive: true }); rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
let passed = 0, failed = 0;
async function step(name, fn) { try { await fn(); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.error('FAIL ' + name + '\n', e); throw e; } }
const pdfText = (p) => execFileSync('pdftotext', ['-layout', p, '-'], { encoding: 'utf8' });
const docXml = (p) => execFileSync('unzip', ['-p', p, 'word/document.xml'], { encoding: 'utf8' });

async function open() {
  const userDir = mkdtempSync(path.join(tmpdir(), 'itf-cs-'));
  const ctx = await chromium.launchPersistentContext(userDir, { headless: false, viewport: { width: 1600, height: 1150 }, acceptDownloads: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`chrome-extension://${sw.url().split('/')[2]}/app.html`);
  const save = async (click, name) => { const [d] = await Promise.all([page.waitForEvent('download'), click()]); const p = path.join(OUT, name); await d.saveAs(p); return { p, suggested: d.suggestedFilename() }; };
  return { ctx, page, errors, save, close: async () => { await ctx.close(); rmSync(userDir, { recursive: true, force: true }); } };
}
const mark = async (page, fields) => {
  const box = await page.locator('#edOverlay').boundingBox(), k = box.width / 595.28;
  for (const [type, x, y, w, h] of fields) {
    await page.selectOption('#edType', type);
    await page.mouse.move(box.x + x * k, box.y + y * k); await page.mouse.down();
    await page.mouse.move(box.x + (x + w / 2) * k, box.y + (y + h / 2) * k); await page.mouse.move(box.x + (x + w) * k, box.y + (y + h) * k); await page.mouse.up();
  }
};
const BUYER = 'Kaveri Agro Foods Pvt Ltd', BADDR = 'SIPCOT Phase 2, Hosur 635126', PAN = 'AAACK1234M', VOUCHER = 'IAM-WO2627-0718';

const A = await open(); let bundlePath;
try {
  const { page, save } = A;
  await step('import PDF template and open Mark fields', async () => {
    await page.fill('#tplName', 'Tally PO'); await page.setInputFiles('#tplFile', fx('sample-invoice.pdf'));
    await page.click('#importBtn'); await page.waitForSelector('#view-editor.active');
    await page.waitForFunction(() => document.querySelector('#edImg').complete && document.querySelector('#edImg').naturalWidth > 0);
    await page.$eval('#edZoom', (e) => { e.value = '1'; e.dispatchEvent(new Event('input')); });
    assert.equal(await page.textContent('#cfCount'), '0');
  });
  await step('add custom fields (button, Enter key, multi-line, duplicate, empty)', async () => {
    await page.fill('#cfName', 'Buyer name'); await page.click('#cfAdd');
    assert.equal(await page.inputValue('#edType'), 'cf_buyer_name', 'new field becomes the field to draw');
    await page.fill('#cfName', 'Buyer address'); await page.check('#cfMulti'); await page.press('#cfName', 'Enter');
    await page.fill('#cfName', 'PAN'); await page.click('#cfAdd');
    await page.fill('#cfName', 'Voucher No'); await page.click('#cfAdd');
    await page.fill('#cfName', 'buyer NAME'); await page.click('#cfAdd'); assert.match(await page.textContent('#cfMsg'), /already exists/);
    await page.fill('#cfName', '  '); await page.click('#cfAdd'); assert.match(await page.textContent('#cfMsg'), /Enter a field name/);
    await page.fill('#cfName', 'Unused thing'); await page.click('#cfAdd');
    assert.equal(await page.textContent('#cfCount'), '5');
    assert.equal(await page.locator('#edType optgroup[label="Custom fields"] option').count(), 5);
  });
  await step('mark custom + built-in boxes; remove an unused custom field', async () => {
    await mark(page, [['cf_buyer_name', 38, 193, 280, 16], ['cf_buyer_address', 38, 209, 280, 30], ['cf_pan', 38, 242, 200, 14],
      ['cf_voucher_no', 358, 106, 200, 16], ['date', 358, 125, 200, 16], ['total', 440, 542, 115, 20]]);
    assert.equal(await page.locator('#edOverlay .rect').count(), 6);
    assert.equal(await page.textContent('.rect[data-type=cf_buyer_name] span'), 'Buyer name');
    assert.match(await page.textContent('.cfrow[data-key=cf_buyer_name]'), /1 box/);
    assert.match(await page.textContent('.cfrow[data-key=cf_unused_thing]'), /not marked/);
    await page.click('.cfrow[data-key=cf_unused_thing] button.danger');
    assert.equal(await page.textContent('#cfCount'), '4'); assert.equal(await page.locator('#edOverlay .rect').count(), 6);
    // the per-box dropdown lists custom fields too
    assert.equal(await page.locator('#edRects .ritem select').first().inputValue(), 'cf_buyer_name');
    await page.fill('#sName', 'IAM Engineering'); await page.fill('#sPattern', 'PO/{SEQ:3}');
    await page.screenshot({ path: path.join(VER, 'cs-01-mark-custom.png') });
    await page.click('#edSave'); await page.waitForSelector('#view-fill.active');
  });
  await step('New invoice shows Custom fields card; values reach the live preview', async () => {
    assert.equal(await page.isVisible('#fCustomCard'), true);
    assert.deepEqual(await page.$$eval('#fCustomFields [data-cf]', (els) => els.map((e) => [e.dataset.cf, e.tagName])),
      [['cf_buyer_name', 'INPUT'], ['cf_buyer_address', 'TEXTAREA'], ['cf_pan', 'INPUT'], ['cf_voucher_no', 'INPUT']]);
    await page.waitForSelector('#fPreview canvas'); await page.waitForTimeout(400);
    const blank = await page.$eval('#fPreview canvas', (c) => c.toDataURL());
    await page.fill('[data-cf=cf_buyer_name]', BUYER); await page.fill('[data-cf=cf_buyer_address]', BADDR);
    await page.fill('[data-cf=cf_pan]', PAN); await page.fill('[data-cf=cf_voucher_no]', VOUCHER);
    await page.locator('#fItems tr').nth(0).locator('[data-k=description]').fill('Steel brackets');
    await page.locator('#fItems tr').nth(0).locator('[data-k=rate]').fill('1000');
    await page.waitForTimeout(500);
    assert.notEqual(await page.$eval('#fPreview canvas', (c) => c.toDataURL()), blank, 'preview re-rendered');
    await page.screenshot({ path: path.join(VER, 'cs-02-fill-custom.png') });
  });
  await step('PDF + DOCX exports contain every custom value', async () => {
    const { p } = await save(() => page.click('#fPdf'), 'custom.pdf'), txt = pdfText(p);
    for (const s of [BUYER, BADDR, PAN, VOUCHER, '₹1,180.00']) assert.ok(txt.includes(s), 'PDF missing ' + s + '\n' + txt);
    const { p: d } = await save(() => page.click('#fDocx'), 'custom.docx'), xml = docXml(d);
    for (const s of [BUYER, BADDR, PAN, VOUCHER]) assert.ok(xml.includes(s), 'DOCX missing ' + s);
    execFileSync('pdftoppm', ['-png', '-r', '90', '-singlefile', p, path.join(VER, 'cs-03-output-pdf')]);
  });
  await step('History: Edit reloads custom values; New blank clears them', async () => {
    await page.click('#fReset'); await page.waitForFunction(() => document.querySelector('#f_invoice_no').value === 'PO/002'); assert.equal(await page.inputValue('[data-cf=cf_buyer_name]'), '');
    await page.click('button[data-view=history]'); await page.waitForSelector('#hList tr button');
    await page.locator('#hList tr').first().locator('button', { hasText: 'Edit' }).click(); await page.waitForSelector('#view-fill.active');
    assert.equal(await page.inputValue('[data-cf=cf_buyer_name]'), BUYER); assert.equal(await page.inputValue('[data-cf=cf_pan]'), PAN);
    const [d] = await Promise.all([page.waitForEvent('download'), (async () => { await page.click('button[data-view=history]'); await page.waitForSelector('#hList tr button'); await page.locator('#hList tr').first().locator('button', { hasText: 'PDF' }).click(); })()]);
    const p = path.join(OUT, 'history.pdf'); await d.saveAs(p); assert.ok(pdfText(p).includes(BUYER));
  });
  await step('Templates → Export downloads a self-contained .json bundle', async () => {
    await page.click('button[data-view=templates]'); await page.waitForSelector('.tile');
    assert.match(await page.textContent('.tile'), /4 custom/);
    const r = await save(() => page.locator('.tile button', { hasText: 'Export' }).click(), 'bundle.json');
    assert.equal(r.suggested, 'tally-po.invoice-template.json'); bundlePath = r.p;
    const b = JSON.parse(readFileSync(bundlePath, 'utf8'));
    assert.equal(b.format, 'invoice-template-filler.template'); assert.equal(b.version, 1);
    assert.equal(b.template.name, 'Tally PO'); assert.equal(b.template.kind, 'pdf');
    assert.deepEqual(b.template.customFields.map((c) => c.label), ['Buyer name', 'Buyer address', 'PAN', 'Voucher No']);
    assert.equal(b.template.rects.length, 6); assert.equal(b.template.seller.name, 'IAM Engineering');
    assert.ok(Buffer.from(b.template.source.data, 'base64').equals(readFileSync(fx('sample-invoice.pdf'))), 'original PDF bytes embedded');
    assert.equal(b.template.source.name, 'sample-invoice.pdf');
  });
  await step('Mark fields → Export also works', async () => {
    await page.locator('.tile button', { hasText: 'Edit fields' }).click(); await page.waitForSelector('#view-editor.active');
    const r = await save(() => page.click('#edExport'), 'bundle-editor.json');
    assert.equal(JSON.parse(readFileSync(r.p, 'utf8')).template.rects.length, 6);
  });
  await step('no page errors (profile A)', async () => assert.deepEqual(A.errors, []));
} finally { await A.close(); }

const B = await open();
try {
  const { page, save } = B;
  await step('fresh profile: invalid JSON shows a clear error', async () => {
    const bad = path.join(OUT, 'bad.json'); writeFileSync(bad, '{ not json');
    await page.setInputFiles('#bundleFile', bad); await page.waitForFunction(() => /✕/.test(document.querySelector('#bundleStatus').textContent));
    assert.match(await page.textContent('#bundleStatus'), /not valid JSON/);
    const wrong = path.join(OUT, 'wrong.json'); writeFileSync(wrong, JSON.stringify({ hello: 1 }));
    await page.setInputFiles('#bundleFile', wrong); await page.waitForFunction(() => /not an Invoice/.test(document.querySelector('#bundleStatus').textContent));
    assert.equal(await page.locator('.tile').count(), 0);
  });
  await step('fresh profile: import shared bundle → listed in Templates', async () => {
    await page.setInputFiles('#bundleFile', bundlePath); await page.waitForFunction(() => /✓ Imported/.test(document.querySelector('#bundleStatus').textContent));
    await page.waitForSelector('.tile'); assert.equal(await page.locator('.tile').count(), 1);
    assert.match(await page.textContent('.tile'), /Tally PO.*6 fields · 4 custom/);
    await page.screenshot({ path: path.join(VER, 'cs-04-imported.png') });
  });
  await step('re-export from fresh profile is identical (fields, rects, bytes, seller)', async () => {
    const r = await save(() => page.locator('.tile button', { hasText: 'Export' }).click(), 'bundle-reexport.json');
    const a = JSON.parse(readFileSync(bundlePath, 'utf8')).template, b = JSON.parse(readFileSync(r.p, 'utf8')).template;
    for (const k of ['name', 'kind', 'source', 'pages', 'rects', 'customFields', 'seller', 'pattern', 'gstRate', 'dueDays', 'logo']) assert.deepEqual(b[k], a[k], k);
  });
  await step('importing again never overwrites: second copy gets a new name', async () => {
    await page.setInputFiles('#bundleFile', bundlePath); await page.waitForFunction(() => /Tally PO \(2\)/.test(document.querySelector('#bundleStatus').textContent));
    await page.waitForFunction(() => document.querySelectorAll('.tile').length === 2);
  });
  await step('fresh profile: Use imported template → fill custom fields → PDF/DOCX', async () => {
    await page.locator('.tile').filter({ has: page.locator('b', { hasText: /^Tally PO$/ }) }).locator('button', { hasText: 'Use' }).click();
    await page.waitForSelector('#view-fill.active'); assert.equal(await page.isVisible('#fCustomCard'), true);
    assert.equal(await page.inputValue('#f_seller_name'), 'IAM Engineering'); assert.equal(await page.inputValue('#f_invoice_no'), 'PO/001');
    await page.fill('[data-cf=cf_buyer_name]', 'Shared Buyer LLP'); await page.fill('[data-cf=cf_pan]', 'BBBBB2222B');
    const { p } = await save(() => page.click('#fPdf'), 'imported.pdf'), txt = pdfText(p);
    for (const s of ['Shared Buyer LLP', 'BBBBB2222B']) assert.ok(txt.includes(s), 'PDF missing ' + s);
    const { p: d } = await save(() => page.click('#fDocx'), 'imported.docx');
    assert.ok(docXml(d).includes('Shared Buyer LLP'));
  });
  await step('no page errors (profile B)', async () => assert.deepEqual(B.errors.filter((e) => !/Invalid template file|not valid JSON/.test(e)), []));
} finally { await B.close(); }
console.log(`\n# custom-share e2e pass ${passed} fail ${failed}`); process.exit(failed ? 1 : 0);
