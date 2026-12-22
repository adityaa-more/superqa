// Curated, SAFE bug-triggering input dataset inspired by minimaxir/big-list-of-naughty-strings
// and OWASP WSTG non-destructive boundary checks.
// Zero destructive payloads (no real XSS execution, no SQLi attacks, no DoS bombs).

export const NAUGHTY_STRINGS = Object.freeze([
  // unicode & i18n
  { id: 'u1', category: 'unicode', label: 'Accented Latin', value: 'José Núñez-Müller', tests: 'UTF-8 storage, search collation, PDF/CSV export' },
  { id: 'u2', category: 'unicode', label: 'CJK characters', value: '测试テスト테스트', tests: 'Multi-byte truncation, font fallback, byte vs char limits' },
  { id: 'u3', category: 'unicode', label: 'RTL Arabic script', value: 'مرحبا بالعالم', tests: 'BiDi layout overflow, cursor movement, text alignment' },
  { id: 'u4', category: 'unicode', label: 'Emoji ZWJ sequence', value: '👨‍👩‍👧‍👦🚀🇮🇳', tests: 'Surrogate pair length bugs (UTF-16 vs grapheme count)' },
  { id: 'u5', category: 'unicode', label: 'Combining diacritics', value: 'e\u0301o\u0308a\u0300', tests: 'Unicode NFC/NFD normalization mismatch on login/search' },
  { id: 'u6', category: 'unicode', label: 'Zero-width space', value: 'test\u200Buser', tests: 'Invisible duplicate accounts, trim bypass, search miss' },

  // quotes, formatting & serialization
  { id: 'f1', category: 'format', label: 'Apostrophe name', value: "O'Brien & Sons", tests: 'Unescaped SQL/HTML/template quoting' },
  { id: 'f2', category: 'format', label: 'Double quotes & slash', value: 'He said "hi" \\ test', tests: 'JSON escaping, CSV export corruption' },
  { id: 'f3', category: 'format', label: 'Leading/trailing spaces', value: '   padded value   ', tests: 'Missing trim(), duplicate key creation' },
  { id: 'f4', category: 'format', label: 'Non-breaking space', value: '100\u00A0000', tests: 'Copy-paste numeric parse failure' },
  { id: 'f5', category: 'format', label: 'Currency & commas', value: '₹1,234.50', tests: 'Currency stripping/parsing and rounding drift' },
  { id: 'f6', category: 'format', label: 'Line breaks', value: 'line1\nline2\r\nline3', tests: 'Single-line field crash, log injection, header break' },
  { id: 'f7', category: 'format', label: 'URL special chars', value: 'a+b&c=d#e%20f?g', tests: 'Unencoded query param truncation & broken routing' },
  { id: 'f8', category: 'format', label: 'Formula prefix (inert)', value: '=1+1', tests: 'CSV/Excel formula export sanitization check' },

  // numeric & precision
  { id: 'n1', category: 'numeric', label: 'Zero', value: '0', tests: 'Falsy-check bug (if (!val)), divide-by-zero' },
  { id: 'n2', category: 'numeric', label: 'Negative zero', value: '-0', tests: 'Sign preservation & JSON/display formatting' },
  { id: 'n3', category: 'numeric', label: 'Negative number', value: '-1', tests: 'Negative quantity/price/discount exploit' },
  { id: 'n4', category: 'numeric', label: 'Float classic', value: '0.1', tests: 'Pair with 0.2 to detect 0.30000000000000004 math leaks' },
  { id: 'n5', category: 'numeric', label: 'High precision decimal', value: '12.3456789', tests: 'Rounding vs truncation mismatch (UI vs backend)' },
  { id: 'n6', category: 'numeric', label: 'Leading zeros', value: '00042', tests: 'Octal parsing or dropped leading zero in ZIP/OTP/ID' },
  { id: 'n7', category: 'numeric', label: 'Beyond MAX_SAFE_INTEGER', value: '9007199254740993', tests: 'Silent 64-bit ID rounding in JS JSON.parse' },
  { id: 'n8', category: 'numeric', label: 'Scientific notation', value: '1e5', tests: 'Number input parsing unexpected acceptance/rejection' },

  // JS / SQL / template reserved words
  { id: 'r1', category: 'reserved', label: 'null string', value: 'null', tests: 'Truthy string vs SQL/JSON NULL coercion' },
  { id: 'r2', category: 'reserved', label: 'undefined string', value: 'undefined', tests: 'Literal sentinel confusion' },
  { id: 'r3', category: 'reserved', label: 'NaN string', value: 'NaN', tests: 'Validation bypass / corrupted numeric state' },
  { id: 'r4', category: 'reserved', label: 'Prototype key', value: '__proto__', tests: 'JS plain-object key collision / lookup crash' },
  { id: 'r5', category: 'reserved', label: 'Constructor key', value: 'constructor', tests: 'Object dictionary lookup returning function' },
  { id: 'r6', category: 'reserved', label: 'Template braces', value: '{{7*7}}', tests: 'Server/client template expression evaluation leak' },

  // inert reflection markers (non-executable!)
  { id: 'x1', category: 'reflection', label: 'Inert HTML bold marker', value: '<b>sqa</b>', tests: 'OWASP WSTG-INPV-01: confirm literal text rendering, never parsed HTML' },
  { id: 'x2', category: 'reflection', label: 'Inert attribute quote marker', value: '"sqa-marker\'test', tests: 'Attribute breakout check without executing script' },

  // date boundaries
  { id: 'd1', category: 'dates', label: 'Leap day (valid)', value: '2024-02-29', tests: 'Valid leap year rejection bug' },
  { id: 'd2', category: 'dates', label: 'Leap day (invalid)', value: '2025-02-29', tests: 'Silent rollover to 2025-03-01 instead of validation error' },
  { id: 'd3', category: 'dates', label: 'Unix epoch', value: '1970-01-01', tests: 'Falsy timestamp / timezone shift to 1969-12-31' },

  // length boundaries
  { id: 'b1', category: 'boundary', label: 'Whitespace only', value: '     ', tests: 'Passes required check without trim()' },
  { id: 'b2', category: 'boundary', label: '256 chars', value: 'A'.repeat(256), tests: 'VARCHAR(255) off-by-one truncation or 500 error' },
  { id: 'b3', category: 'boundary', label: '1024 chars', value: 'B'.repeat(1024), tests: 'Card/table CSS overflow, DB error, HTTP 414' },
].map((entry) => Object.freeze(entry)));

export const NAUGHTY_CATEGORIES = Object.freeze([
  'all',
  ...new Set(NAUGHTY_STRINGS.map((s) => s.category)),
]);

export function getNaughtyPayloads(category = 'all', limit = 40) {
  const cat = String(category || 'all').toLowerCase();
  const list = cat === 'all' ? NAUGHTY_STRINGS : NAUGHTY_STRINGS.filter((s) => s.category === cat);
  const parsed = Number(limit);
  const safeLimit = Number.isFinite(parsed)
    ? Math.max(1, Math.min(NAUGHTY_STRINGS.length, Math.trunc(parsed)))
    : 40;
  return list.slice(0, safeLimit);
}

export function formatPayloadsText(list) {
  return list.map((p) => `- [${p.category}/${p.id}] ${p.label}: ${JSON.stringify(p.value)} — ${p.tests}`).join('\n');
}
