// Zero-AI Passive Defect Scanner.
// Inspects Playwright/MCP text outputs (snapshots, console logs, network requests) automatically
// to surface subtle defects that casual click-through testing often misses — even on stable apps.

const SNAPSHOT_RULES = [
  {
    code: 'leaked_nan',
    severity: 'major',
    category: 'data',
    re: /\bNaN\b/,
    title: 'Rendered "NaN" visible in UI',
    why: 'Numeric calculation produced Not-a-Number and leaked into user-facing text.',
  },
  {
    code: 'leaked_object',
    severity: 'major',
    category: 'ui',
    re: /\[object Object\]/,
    title: 'Rendered "[object Object]" visible in UI',
    why: 'Unformatted JS object was coerced directly into UI text.',
  },
  {
    code: 'leaked_invalid_date',
    severity: 'major',
    category: 'data',
    re: /\bInvalid Date\b/,
    title: 'Rendered "Invalid Date" visible in UI',
    why: 'Date parsing failed and leaked raw JS error text.',
  },
  {
    code: 'leaked_undefined',
    severity: 'major',
    category: 'ui',
    re: /(?:^|[\s:>"]|")(?:undefined)(?:$|[\s<.,!?;:"])/,
    title: 'Suspicious literal "undefined" in UI text',
    why: 'Missing field or state variable may be rendered directly.',
    skipLineRe: /type=|aria-|console|error stack|ref=|javascript:/i,
  },
  {
    code: 'raw_crash_banner',
    severity: 'critical',
    category: 'functional',
    re: /\b(Unhandled Runtime Error|Hydration failed|TypeError:|ReferenceError:|Cannot read propert|SQLSTATE\[|SyntaxError:.*SQL|Traceback \(most recent call last\)|NullPointerException)/i,
    title: 'Runtime/backend error or stack trace leaked into page',
    why: 'Internal exception text exposed in the rendered DOM.',
  },
  {
    code: 'placeholder_copy',
    severity: 'minor',
    category: 'copy',
    re: /\b(Lorem ipsum|TODO:|FIXME:|TBD|console\.log\()/i,
    title: 'Placeholder / developer copy left in UI',
    why: 'Unfinished text or debug marker visible to end users.',
  },
  {
    code: 'untranslated_key',
    severity: 'minor',
    category: 'copy',
    re: /"([a-z]{2,}\.[a-z][a-zA-Z0-9_]+\.[a-zA-Z0-9_]+)"/,
    title: 'Possible raw i18n translation key in UI',
    why: 'Quoted dotted key looks like an untranslated localization string.',
    skipLineRe: /https?:|www\.|\.com|\.org|\.net|\.io|\.json|\.js|\.css|\.png|\.jpg|@|mailto:|page url:/i,
  },
  {
    code: 'template_leak',
    severity: 'major',
    category: 'ui',
    re: /\{\{(?!secret:)[a-zA-Z0-9_.-]{2,40}\}\}/,
    title: 'Unresolved template variable ({{...}}) in UI',
    why: 'Template placeholder was not interpolated before rendering.',
  },
];

const SENSITIVE_PARAM_RE = /[?&](password|passwd|pwd|mpin|tpin|otp|pin|secret|api_?key|access_?token|auth_?token|token)=([^&\s]+)/i;
const SENSITIVE_PARAM_GLOBAL_RE = /([?&](?:password|passwd|pwd|mpin|tpin|otp|pin|secret|api_?key|access_?token|auth_?token|token)=)([^&\s]+)/gi;

function redactUrl(url) {
  return String(url || '').replace(SENSITIVE_PARAM_GLOBAL_RE, '$1[REDACTED]');
}

function snippet(line, max = 140) {
  const s = String(line || '').trim().replace(/\s+/g, ' ');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function scanSnapshotText(text, rawPageUrl = '') {
  const pageUrl = redactUrl(rawPageUrl);
  const findings = [];
  const seen = new Set();
  const lines = String(text || '').split('\n');

  for (const line of lines) {
    // Strip YAML structural prefixes like `- textbox [ref=e12]:`
    if (/^\s*-\s*Page (URL|Title):/i.test(line)) continue;
    for (const rule of SNAPSHOT_RULES) {
      if (rule.skipLineRe && rule.skipLineRe.test(line)) continue;
      if (rule.re.test(line)) {
        const key = `${rule.code}:${snippet(line, 60)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          code: rule.code,
          severity: rule.severity,
          category: rule.category,
          title: rule.title,
          detail: `${rule.why} Sample: ${snippet(line)}`,
          pageUrl,
        });
      }
    }

    // Detect unlabeled interactive buttons/inputs (missing accessible name)
    if (/^\s*-\s*(button|link|textbox|combobox)\s+\[ref=[a-z0-9]+\]\s*$/i.test(line)) {
      const role = line.match(/^\s*-\s*(\w+)/i)?.[1] || 'control';
      const key = `a11y_unlabeled:${role}:${pageUrl}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({
          code: 'a11y_unlabeled',
          severity: 'minor',
          category: 'a11y',
          title: `Interactive ${role} missing accessible name/label`,
          detail: `Control has no readable label for screen readers or reliable automation: ${snippet(line)}`,
          pageUrl,
        });
      }
    }
  }

  // Check URL query parameters for sensitive leakage
  if (rawPageUrl && SENSITIVE_PARAM_RE.test(rawPageUrl)) {
    const param = rawPageUrl.match(SENSITIVE_PARAM_RE)?.[1] || 'secret';
    findings.push({
      code: 'sensitive_query_param',
      severity: 'critical',
      category: 'security',
      title: `Sensitive parameter "${param}" exposed in URL query string`,
      detail: `URL contains "${param}=" which leaks into browser history, logs, and Referer headers.`,
      pageUrl,
    });
  }

  return findings;
}

export function scanConsoleText(text, pageUrl = '') {
  const findings = [];
  const lines = String(text || '').split('\n').filter((l) => l.trim());
  const errors = lines.filter((l) => /\[ERROR\]|^error\b|uncaught|unhandled|hydration|typeerror|referenceerror|failed to load resource/i.test(l));
  const warnings = lines.filter((l) => /\[WARNING\]|deprecated|violation|content security policy/i.test(l));

  if (errors.length) {
    findings.push({
      code: 'console_errors',
      severity: errors.some((e) => /typeerror|referenceerror|uncaught|unhandled|500/i.test(e)) ? 'major' : 'minor',
      category: 'runtime',
      title: `${errors.length} browser console error(s) detected`,
      detail: errors.slice(0, 3).map((e) => snippet(e, 140)).join(' | '),
      pageUrl,
    });
  }
  if (warnings.length >= 3) {
    findings.push({
      code: 'console_warnings',
      severity: 'cosmetic',
      category: 'runtime',
      title: `${warnings.length} browser console warning(s) (CSP/deprecation/a11y)`,
      detail: warnings.slice(0, 2).map((w) => snippet(w, 120)).join(' | '),
      pageUrl,
    });
  }
  return findings;
}

export function scanNetworkText(text, pageUrl = '') {
  const findings = [];
  const lines = String(text || '').split('\n').filter((l) => l.trim());
  const failed = [];
  const reqCounts = new Map();

  for (const line of lines) {
    const statusMatch = line.match(/=>\s*\[?(\d{3})\]?|\bstatus[:= ]+(\d{3})\b|\s([45]\d{2})\b/i);
    const status = statusMatch ? Number(statusMatch[1] || statusMatch[2] || statusMatch[3]) : 0;
    if (status >= 400) {
      failed.push(snippet(line, 130));
    }
    if (SENSITIVE_PARAM_RE.test(line)) {
      const param = line.match(SENSITIVE_PARAM_RE)?.[1] || 'secret';
      findings.push({
        code: 'network_sensitive_query',
        severity: 'critical',
        category: 'security',
        title: `Sensitive param "${param}" sent in network URL query string`,
        detail: `Move credentials/tokens into headers or POST body.`,
        pageUrl,
      });
    }
    // Detect duplicate identical requests (potential double-fetch / N+1)
    const reqMatch = line.match(/\b(GET|POST|PUT|DELETE|PATCH)\s+(https?:\/\/[^\s\]"]+|\/[^\s\]"]+)/i);
    if (reqMatch) {
      const key = `${reqMatch[1].toUpperCase()} ${reqMatch[2].split('?')[0]}`;
      reqCounts.set(key, (reqCounts.get(key) || 0) + 1);
    }
  }

  if (failed.length) {
    const has5xx = failed.some((f) => /\b5\d{2}\b/.test(f));
    findings.push({
      code: 'network_failures',
      severity: has5xx ? 'critical' : 'major',
      category: 'api',
      title: `${failed.length} failed network request(s) (${has5xx ? 'includes 5xx' : '4xx'})`,
      detail: failed.slice(0, 3).join(' | '),
      pageUrl,
    });
  }

  const bursts = [...reqCounts.entries()].filter(([, n]) => n >= 4);
  if (bursts.length) {
    findings.push({
      code: 'network_burst_n_plus_1',
      severity: 'minor',
      category: 'performance',
      title: `Possible duplicate fetch / N+1 request burst`,
      detail: bursts.slice(0, 3).map(([k, n]) => `${n}× ${k}`).join(', '),
      pageUrl,
    });
  }

  return findings;
}

export function mergeFindings(existing = [], incoming = []) {
  const keys = new Set(existing.map((f) => `${f.code}:${f.title}`));
  const added = [];
  for (const f of incoming) {
    const k = `${f.code}:${f.title}`;
    if (!keys.has(k)) {
      keys.add(k);
      const item = { id: `sig-${existing.length + added.length + 1}`, at: new Date().toISOString(), ...f };
      added.push(item);
    }
  }
  return { all: [...existing, ...added], added };
}

// Token-saving snapshot compressor: keeps all interactive refs, headings, alerts, and errors
// intact while collapsing very long repetitive list/row runs and blank noise.
export function compressSnapshot(text, maxChars = 20000) {
  const lines = String(text || '').split('\n');
  const out = [];
  let prevShape = '';
  let repeatCount = 0;

  const shapeOf = (line) => line
    .replace(/\[ref=[a-z0-9]+\]/gi, '[ref=]')
    .replace(/"[^"]{1,80}"/g, '""')
    .replace(/\d+/g, '#')
    .trim();

  for (const line of lines) {
    if (!line.trim()) continue;
    const important = /alert|error|dialog|heading|textbox|password|button|page url|invalid|fail/i.test(line);
    const shape = shapeOf(line);
    if (!important && shape && shape === prevShape) {
      repeatCount++;
      if (repeatCount <= 3) out.push(line);
      else if (repeatCount === 4) out.push('  ... [repeated rows collapsed by SuperQA to save tokens]');
      continue;
    }
    if (repeatCount > 4) out[out.length - 1] = `  ... [${repeatCount - 3} similar item(s) collapsed by SuperQA]`;
    repeatCount = 0;
    prevShape = shape;
    out.push(line);
  }
  if (repeatCount > 4) out[out.length - 1] = `  ... [${repeatCount - 3} similar item(s) collapsed by SuperQA]`;

  const joined = out.join('\n');
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars)}\n[cut at ${maxChars} chars to save tokens — pass target/depth for a narrower snapshot.]`;
}
