// The safety guard. Plain code, not AI: it checks every driver action before it runs.
//  - risky clicks/actions (pay, place order, delete...) need a human "allow" (always blocked on Prod)
//  - the AI stays on the app's own site(s) / mobile package(s) / DB aliases
//  - performance load tests are hard-blocked on Prod and capped by VU / duration limits
//  - database queries are strictly read-only single-statement SELECT/EXPLAIN/SHOW/DESCRIBE
//  - secrets: the AI writes {{secret:NAME}}; real values are filled in here and hidden again in logs
import { checkPolicy, originAllowed, safeOrigin } from './drivers/policies.js';

const RISKY_TOOLS = new Set(['browser_click', 'browser_select_option', 'browser_fill_form', 'browser_drag', 'browser_type']);

// secrets:  logins the AI may type in this run, { NAME: value }
// maskOnly: other known secret values (other apps' logins): never typed, but still hidden in every log
export function createGuard({
  dangerWords = [],
  env = 'dev',
  allowedOrigins = [],
  allowedApps = [],
  secrets = {},
  maskOnly = {},
  perfLimits = {},
  dbLimits = {},
  appRoot = '',
}) {
  const refLabels = new Map();
  const dangerRe = dangerWords.length
    ? new RegExp(`\\b(${dangerWords.map(escapeRe).join('|')})\\b`, 'i')
    : null;
  const secretPairs = Object.entries({ ...maskOnly, ...secrets })
    .filter(([, v]) => v && v.length >= 3)
    .sort((a, b) => b[1].length - a[1].length)
    .map(([name, v]) => [name, /^\d+$/.test(v) ? new RegExp(`(?<!\\d)${v}(?!\\d)`, 'g') : v]);
  const splitSecrets = Object.entries({ ...maskOnly, ...secrets }).filter(([, v]) => v && v.length >= 3 && v.length <= 8);

  return {
    learn(text) {
      for (const line of String(text || '').split('\n')) {
        const m = line.match(/\[ref=([a-z0-9]+)\]/);
        if (m) refLabels.set(m[1], line.replace(/^[\s+\-]*/, '').slice(0, 160));
      }
    },

    labelFor(target) {
      return refLabels.get(target) || target || '';
    },

    // Backward-compatible Playwright check
    check(tool, args = {}) {
      if (tool === 'browser_navigate' || (tool === 'browser_tabs' && args.url)) {
        if (!originAllowed(args.url, allowedOrigins)) {
          return { ok: false, kind: 'blocked', reason: `Outside the app being tested (${safeOrigin(args.url)}). Allowed: ${allowedOrigins.join(', ')}` };
        }
      }
      if (tool === 'browser_file_upload' && env === 'prod') {
        return { ok: false, kind: 'blocked', reason: 'File uploads are off on Production.' };
      }
      if (RISKY_TOOLS.has(tool) && dangerRe) {
        if (tool === 'browser_type' && !args.submit) return { ok: true };
        const label = describe(tool, args, refLabels);
        const hit = label.match(dangerRe);
        if (hit) {
          if (env === 'prod') return { ok: false, kind: 'blocked', reason: `"${hit[0]}" actions are never allowed on Production.`, label };
          return { ok: false, kind: 'danger', reason: `This looks like a "${hit[0]}" action.`, label };
        }
      }
      return { ok: true };
    },

    // Policy-aware check for ANY MCP driver (web, diagnostics, mobile, perf, db, api)
    checkForDriver(driverSpec, tool, args = {}) {
      const policy = driverSpec?.policy || 'web';
      if (policy === 'web' && tool.startsWith('browser_')) return this.check(tool, args);
      return checkPolicy({
        policy,
        tool,
        args,
        env,
        allowedOrigins,
        allowedApps,
        dangerRe,
        describe: (t, a) => describe(t, a, refLabels),
        limits: { ...perfLimits, ...dbLimits, ...(driverSpec?.limits || {}) },
        appRoot,
      });
    },

    fillSecrets(value) {
      if (typeof value === 'string') {
        return value.replace(PLACEHOLDER_RE, (all, name, index) => {
          const v = secrets[name];
          if (v === undefined) return all;
          if (!index) return v;
          return v[Number(index) - 1] ?? all;
        });
      }
      if (Array.isArray(value)) return value.map((v) => this.fillSecrets(v));
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.fillSecrets(v)]));
      }
      return value;
    },

    unknownSecrets(value) {
      const bad = [];
      for (const m of String(JSON.stringify(value ?? '')).matchAll(PLACEHOLDER_RE)) {
        const [all, name, index] = m;
        const v = secrets[name];
        if (v === undefined || (index && (Number(index) < 1 || Number(index) > v.length))) bad.push(all.slice(9, -2));
      }
      return [...new Set(bad)];
    },

    pinLengths() {
      return Object.fromEntries(Object.entries(secrets).filter(([, v]) => /^\d{3,8}$/.test(v)).map(([n, v]) => [n, v.length]));
    },

    typesWholePin(text) {
      return [...String(text ?? '').matchAll(PLACEHOLDER_RE)].some((m) => !m[2] && /^\d{3,8}$/.test(secrets[m[1]] ?? ''));
    },

    mask(text) {
      let out = String(text ?? '');
      // Redact common auth tokens/headers in API traces
      out = out.replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{12,}/gi, '$1[REDACTED]');
      for (const [name, v] of secretPairs) {
        out = typeof v === 'string' ? out.split(v).join(`{{secret:${name}}}`) : out.replace(v, `{{secret:${name}}}`);
      }
      return maskSplitBoxes(out, splitSecrets);
    },

    isOutside(url) {
      return url && /^https?:/i.test(url) && !originAllowed(url, allowedOrigins);
    },
  };
}

const PLACEHOLDER_RE = /\{\{secret:([A-Z0-9_]+)(?:\[(\d{1,2})\])?\}\}/g;

export function secretNamesIn(text) {
  return [...String(text ?? '').matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
}

const GOAL_SECRET_RE = /\b(client\s*(?:id|code)|user(?:name|id)|login\s*id|e-?mail|pass(?:word)?|pwd|m-?pin|t-?pin|otp|pin|code)\b(?:\s*(?:is|=|:))?\s+(?!\{\{secret:)([^\s,;"'()]+|"[^"]+"|'[^']+')/gi;

const GOAL_KIND = (label) => {
  const l = label.toLowerCase().replace(/[\s-]/g, '');
  if (l.startsWith('pass') || l === 'pwd') return 'PASSWORD';
  if (l.includes('mpin')) return 'MPIN';
  if (l.includes('tpin')) return 'TPIN';
  if (l.includes('otp')) return 'OTP';
  if (l.includes('pin') || l === 'code') return 'PIN';
  return 'LOGIN';
};

const STOP_WORDS_RE = /^(and|or|the|is|are|was|were|not|no|blank|empty|wrong|invalid|incorrect|missing|screen|page|field|box|code|button|shows?|fails?|works?|passes?|rejects?|accepts?|error|message|check|must|should|triggers?|displays?|resets?|clears?|saves?|keeps?|still|also|too|for|with|from|into|when|then|that|this|but|has|have|had|can|will|does|did|here|there|again|only)$/i;

export function hideSecretsInGoal(goal) {
  const text = String(goal ?? '');
  const secrets = {};
  const labels = [];
  const used = new Set();
  const out = text.replace(GOAL_SECRET_RE, (full, label, raw) => {
    const clean = raw.replace(/^["']|["']$/g, '').replace(/[.;]+$/, '');
    const kind = GOAL_KIND(label);
    if (kind === 'LOGIN') return full;
    if (clean.length < 3 || clean.length > 100) return full;
    if (STOP_WORDS_RE.test(clean)) return full;
    if (kind !== 'PASSWORD' && !/^[0-9A-Za-z]{3,10}$/.test(clean)) return full;
    const base = kind;
    let name = base;
    let n = 2;
    while (used.has(name) && secrets[name] !== clean) name = `${base}_${n++}`;
    used.add(name);
    secrets[name] = clean;
    if (!labels.includes(label.trim())) labels.push(label.trim());
    const trail = raw.slice(clean.length + (raw.startsWith('"') || raw.startsWith("'") ? 1 : 0));
    return `${label}: {{secret:${name}}}${trail}`;
  });
  return { goal: out, secrets, labels };
}

function maskSplitBoxes(text, splitSecrets) {
  if (!splitSecrets.length) return text;
  let out = text;
  for (const [name, v] of splitSecrets) {
    const chars = [...v].map(escapeRe);
    const re = new RegExp(`(${chars.join('[\\s\\S]{0,60}?')})`, 'g');
    out = out.replace(re, (m) => {
      const boxCount = (m.match(/textbox|input|spinbutton|value="/gi) || []).length;
      if (boxCount < Math.min(2, chars.length - 1)) return m;
      let i = 0;
      return m.replace(new RegExp(chars.map((c) => `(?<!\\w)${c}(?!\\w)`).join('|'), 'g'), () => `{{secret:${name}[${++i}]}}`);
    });
  }
  return out;
}

function describe(tool, args, refLabels) {
  const parts = [tool];
  if (args.element) parts.push(args.element);
  if (args.target) parts.push(refLabels.get(args.target) || args.target);
  if (args.text) parts.push(args.text);
  if (args.value) parts.push(args.value);
  if (Array.isArray(args.values)) parts.push(args.values.join(' '));
  if (Array.isArray(args.fields)) {
    for (const f of args.fields) {
      if (f.name) parts.push(f.name);
      if (f.target) parts.push(refLabels.get(f.target) || f.target);
    }
  }
  return parts.join(' ');
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
