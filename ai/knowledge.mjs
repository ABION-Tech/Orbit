// Knowledge-aware drafting helpers. No network, no model: plain functions that can be tested exactly.
// Rule: only records an owner/admin marked "verified" are ever sent to the AI as facts.
// Unverified and assumption records stay out of the prompt, so the AI cannot repeat them as if they were true.

const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

// Facts for the prompt, newest first, capped so one workspace cannot flood the prompt (or the token cap).
export function verifiedFacts(records, { maxFacts = 40, maxChars = 6000 } = {}) {
  const out = []; let used = 0;
  for (const r of Array.isArray(records) ? records : []) {
    if (!r || r.verification !== 'verified') continue;
    const fact = clean(r.body, 600); if (!fact) continue;
    const f = { ref: 'K' + (out.length + 1), kind: clean(r.kind, 20), fact, source: clean(r.source, 120) };
    const size = JSON.stringify(f).length;
    if (out.length >= maxFacts || used + size > maxChars) break;
    out.push(f); used += size;
  }
  return out;
}

// A verified business profile, as records verifiedFacts understands. Revenue, budget and challenges are private planning notes: never sent.
const PROFILE_FACTS = { name: 'Business name', location: 'Location', industry: 'Industry', website: 'Website', products: 'Products and services', prices: 'Prices', customers: 'Customers' };
export const profileRecords = data => Object.entries(PROFILE_FACTS).filter(([k]) => data?.[k]).flatMap(([k, label]) => String(data[k]).replace(/\s+/g, ' ').match(/.{1,550}(\s|$)|.{1,550}/g).map(part => ({ kind: 'profile', body: label + ': ' + part, source: 'Business profile', verification: 'verified' })));

// Accept facts only in the shape verifiedFacts produces. Anything else is dropped.
export function normalizeFacts(v) {
  if (!Array.isArray(v)) return null;                                   // null = "not checked against Knowledge" (for example local mode)
  return v.slice(0, 40).map((f, i) => ({ ref: 'K' + (i + 1), kind: clean(f?.kind, 20), fact: clean(f?.fact, 600), source: clean(f?.source, 120) })).filter(f => f.fact);
}

// ---- figures -------------------------------------------------------------------------------------------------------
// A "figure" is a number a reader would take as a claim: a price, a percentage, a quantity with a unit, or a large count.
// Small bare numbers ("3 tips", "Day 2"), years, clock times and phone-like digit strings are not figures.
const MULT = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 };
const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const SCALE = String.raw`(?:\s?(?:k|thousand|million|billion|m|b)\b)?`;
const CUR = String.raw`(?:₦|\$|£|€|GH₵|US\$|(?<![A-Za-z])N(?=\s?\d)|(?:NGN|USD|GBP|EUR|KES|KSh|GHS|ZAR|UGX|TZS|XOF)\s?)`;
const UNIT = String.raw`(?:hours?|hrs?|days?|weeks?|months?|minutes?|mins?|years?|yrs?|customers?|clients?|students?|users?|orders?|people|members?|stores?|branches|farmers?|kg|km|litres?|liters?|naira|dollars?|percent)`;
const RES = [
  new RegExp(String.raw`${CUR}\s?(${NUM})${SCALE}`, 'giu'),                            // ₦5,000  $20  N5000  NGN 5k
  new RegExp(String.raw`(${NUM})\s?(?:%|percent\b)`, 'giu'),                           // 20%  20 percent
  new RegExp(String.raw`(${NUM})${SCALE}\s?(?:\+\s?)?${UNIT}\b`, 'giu'),               // 24 hours  500 customers  5k naira  10+ years
  new RegExp(String.raw`(?<![\d,.])(\d{1,3}(?:,\d{3})+)(?![\d,])`, 'gu'),              // 12,000 on its own
  new RegExp(String.raw`(?<![\d,.])(\d{3,})\s?\+`, 'gu'),                              // 500+
];

function toValue(numText, tail) {
  const n = Number(String(numText).replace(/,/g, '')); if (!Number.isFinite(n)) return null;
  const m = /^\s?(k|thousand|million|billion|m|b)\b/i.exec(tail || '');
  return m ? n * MULT[m[1].toLowerCase()] : n;
}

export function figuresIn(text) {
  const t = String(text || '').replace(/#[\p{L}\p{N}_]+/gu, ' ').replace(/https?:\/\/\S+/gi, ' ');   // hashtags and links are not claims
  const seen = new Map();
  for (const re of RES) {
    re.lastIndex = 0; let m;
    while ((m = re.exec(t))) {
      const raw = m[0].trim(); const numText = m[1];
      const inner = m[0].slice(m[0].indexOf(numText) + numText.length);
      const value = toValue(numText, inner);
      if (value == null) continue;
      if (/^(19|20)\d\d$/.test(String(numText)) && !/[%₦$£€]/.test(raw)) continue;      // a year
      if (!seen.has(value + '|' + raw.toLowerCase())) seen.set(value + '|' + raw.toLowerCase(), { text: raw.replace(/\s+/g, ' '), value, at: m.index });
    }
  }
  // two patterns can match the same number ("₦5,000" and "5,000"): keep one entry per value
  const byValue = new Map(); for (const f of [...seen.values()].sort((a, b) => a.at - b.at)) if (!byValue.has(f.value)) byValue.set(f.value, f);
  return [...byValue.values()].map(({ text, value }) => ({ text, value }));
}

// Every number value mentioned in some text, with or without a unit. Used for what the verified facts support.
function numbersIn(text) {
  const out = new Set(); const re = new RegExp(String.raw`(${NUM})(\s?(?:k|thousand|million|billion|m|b)\b)?`, 'giu'); let m;
  const t = String(text || '');
  while ((m = re.exec(t))) { const v = toValue(m[1], m[2]); if (v != null) out.add(v); }
  return out;
}

// Figures in `text` that none of the supporting texts mention. Support = same number, whatever the unit around it.
// That is deliberately tolerant: it misses a wrong unit ("24 hours" vs "24 days"), but it does not cry wolf on formatting (5000 vs 5,000 vs 5k).
export function unsupportedFigures(text, supportTexts) {
  const have = new Set(); for (const s of supportTexts || []) for (const v of numbersIn(s)) have.add(v);
  return figuresIn(text).filter(f => !have.has(f.value));
}
