// Field catalogue for the "mark once" editor.
export const FIELD_TYPES = [
  ['seller_name', 'Seller name', 'seller'], ['seller_address', 'Seller address', 'seller'], ['seller_gstin', 'Seller GSTIN', 'seller'],
  ['client_name', 'Client name', 'client'], ['client_address', 'Client address', 'client'], ['client_gstin', 'Client GSTIN', 'client'],
  ['place_of_supply', 'Place of supply / state', 'invoice'], ['invoice_no', 'Invoice no.', 'invoice'], ['date', 'Invoice date', 'invoice'],
  ['due_date', 'Due date', 'invoice'], ['line_items', 'Line items table', 'items'], ['subtotal', 'Subtotal', 'calc'],
  ['cgst', 'CGST', 'calc'], ['sgst', 'SGST', 'calc'], ['igst', 'IGST', 'calc'], ['total', 'Total', 'calc'],
  ['amount_words', 'Amount in words', 'calc'], ['notes', 'Notes', 'invoice'], ['logo', 'Logo slot', 'logo'], ['custom', 'Custom text', 'custom'],
].map(([id, label, group]) => ({ id, label, group }));
export const FIELD = Object.fromEntries(FIELD_TYPES.map((f) => [f.id, f]));
export const MULTILINE = new Set(['seller_address', 'client_address', 'notes', 'amount_words', 'custom']);

// ---------- template-level custom fields ----------
// A template may define its own named fields (e.g. "Buyer name", "Consignee", "PAN").
// Each is { key: 'cf_buyer_name', label: 'Buyer name', multiline: false }. A marked rect uses the key as its type,
// and the value lives in inv.fields[key], so layout/PDF/DOCX treat it exactly like a built-in text field.
// Templates saved before this feature simply have no `customFields` (treated as []).
export const CF_PREFIX = 'cf_';
export const MAX_CUSTOM_LABEL = 60;
export const isCustomKey = (type) => typeof type === 'string' && type.startsWith(CF_PREFIX);
export const customFieldsOf = (tpl) => (Array.isArray(tpl?.customFields) ? tpl.customFields : []);
export function customKey(label, taken = []) {
  const base = CF_PREFIX + (String(label).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'field');
  const used = new Set(taken); let key = base, n = 2;
  while (used.has(key)) key = `${base}_${n++}`;
  return key;
}
/** Adds (or returns the existing, case-insensitive same-label) custom field. Mutates tpl. */
export function addCustomField(tpl, label, multiline = false) {
  label = String(label ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CUSTOM_LABEL);
  if (!label) throw new Error('Enter a field name');
  const list = (tpl.customFields = customFieldsOf(tpl).slice());
  const ex = list.find((c) => c.label.toLowerCase() === label.toLowerCase());
  if (ex) return ex;
  const def = { key: customKey(label, list.map((c) => c.key)), label, multiline: !!multiline };
  list.push(def); return def;
}
/** Removes a custom field definition; its marked boxes are removed too. Returns number of boxes removed. */
export function removeCustomField(tpl, key) {
  tpl.customFields = customFieldsOf(tpl).filter((c) => c.key !== key);
  const before = (tpl.rects || []).length; tpl.rects = (tpl.rects || []).filter((r) => r.type !== key);
  return before - tpl.rects.length;
}
export const customUsage = (tpl, key) => (tpl.rects || []).filter((r) => r.type === key).length;
/** Built-in fields + this template's custom fields, for dropdowns. */
export function fieldOptions(tpl) {
  return [...FIELD_TYPES, ...customFieldsOf(tpl).map((c) => ({ id: c.key, label: c.label, group: 'template', multiline: !!c.multiline }))];
}
export function fieldLabel(tpl, type) {
  if (FIELD[type]) return FIELD[type].label;
  const c = customFieldsOf(tpl).find((x) => x.key === type);
  return c ? c.label : isCustomKey(type) ? type.slice(CF_PREFIX.length).replace(/_/g, ' ') : String(type);
}
export const isMultilineField = (tpl, type) => MULTILINE.has(type) || String(type).endsWith('address') || !!customFieldsOf(tpl).find((c) => c.key === type)?.multiline;
