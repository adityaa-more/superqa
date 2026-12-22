// Distilled from schemathesis/schemathesis (~3.9k stars):
// Schema-driven OpenAPI / REST edge-case probe generator (safe, read-only & non-destructive).
// Hard-blocked on Production.
import { originAllowed, safeOrigin } from '../drivers/policies.js';

export function generateApiFuzzPlan({ method = 'GET', path: apiPath = '/', params = [], env = 'dev' } = {}) {
  if (env === 'prod') {
    return { ok: false, error: 'API fuzz probe generation/execution is hard-blocked on Production. Use dev or staging.' };
  }
  const m = String(method || 'GET').toUpperCase();
  const cases = [
    { id: 'auth_missing', desc: 'Call without Authorization header', mutate: 'remove_auth', expect: '401 Unauthorized (never 200 with data or 500 stack trace)' },
    { id: 'auth_invalid', desc: 'Call with malformed token "Bearer invalid.sqa.token"', mutate: 'invalid_auth', expect: '401 Unauthorized (no internal stack trace)' },
    { id: 'accept_weird', desc: 'Send unexpected Accept header "application/xml"', mutate: 'accept_xml', expect: '406 or clean JSON fallback, never 500' },
  ];

  if (m === 'GET') {
    cases.push(
      { id: 'page_zero', desc: 'Query ?limit=0&page=0', query: { limit: 0, page: 0 }, expect: '400 validation error or safe empty list, never 500' },
      { id: 'page_negative', desc: 'Query ?limit=-1&page=-5', query: { limit: -1, page: -5 }, expect: '400 validation error (never negative SQL OFFSET crash)' },
      { id: 'page_huge', desc: 'Query ?limit=100000', query: { limit: 100000 }, expect: 'Capped page size or 400 (never OOM/timeout)' },
      { id: 'sort_unknown', desc: 'Query ?sort=__nonexistent_sqa__', query: { sort: '__nonexistent_sqa__' }, expect: '400 or default sort (never SQL column error 500)' },
    );
  } else {
    cases.push(
      { id: 'empty_body', desc: 'Send empty JSON body {}', body: {}, expect: '400/422 listing missing required fields (never 500)' },
      { id: 'wrong_types', desc: 'Swap string/number/boolean types on key fields', mutate: 'swap_types', expect: '400/422 type validation error (never silent coercion or 500)' },
      { id: 'extra_field', desc: 'Include unknown extra field "__sqa_extra": true', body: { __sqa_extra: true }, expect: 'Ignored or 400 (never mass-assignment leak)' },
      { id: 'malformed_json', desc: 'Send malformed JSON body "{broken"', rawBody: '{broken', expect: '400 Bad Request JSON error (never 500 stack trace)' },
    );
  }

  for (const p of Array.isArray(params) ? params.slice(0, 6) : []) {
    cases.push(
      { id: `param_${p}_empty`, desc: `Set param "${p}" to "" (empty)`, param: p, value: '', expect: 'Clean 400/422 or default behavior' },
      { id: `param_${p}_long`, desc: `Set param "${p}" to 300 chars`, param: p, value: 'A'.repeat(300), expect: 'Truncated cleanly or 400 (never 500/SQL error)' },
      { id: `param_${p}_unicode`, desc: `Set param "${p}" to Unicode/quote "O'Brien 🚀"`, param: p, value: "O'Brien 🚀", expect: 'Handled safely without encoding crash' },
    );
  }

  return {
    ok: true,
    endpoint: `${m} ${apiPath}`,
    note: 'Watch specifically for HTTP 200 carrying {error:...}, HTTP 5xx, stack traces, or slow (>2s) responses.',
    cases,
  };
}

export function formatApiFuzzText(res) {
  if (!res.ok) return `Error: ${res.error}`;
  return [
    `Schemathesis-style API probe plan for ${res.endpoint} (${res.cases.length} cases):`,
    res.note,
    ...res.cases.map((c) => `- [${c.id}] ${c.desc} → expect: ${c.expect}`),
  ].join('\n');
}

// Safe, bounded, pure-JS GET-only API fuzzer runner (0 external deps, 0 AI tokens per request).
// Hard-blocked on Production, allowedOrigins-guarded, max 10 requests, 150ms polite spacing.
export async function runApiFuzzGet({ url, params = [], allowedOrigins = [], env = 'dev', maxRequests = 10, delayMs = 150 } = {}) {
  if (env === 'prod') {
    return { ok: false, error: 'Live API fuzzing is hard-blocked on Production. Use dev or staging.' };
  }
  let base;
  try { base = new URL(String(url || '').trim()); } catch {
    return { ok: false, error: 'Provide a valid http(s) URL.' };
  }
  if (!/^https?:$/.test(base.protocol)) {
    return { ok: false, error: 'Only http:// and https:// URLs are supported.' };
  }
  if (allowedOrigins.length && !originAllowed(base.href, allowedOrigins)) {
    return { ok: false, error: `Origin ${safeOrigin(base.href)} is outside allowedOrigins (${allowedOrigins.join(', ')}).` };
  }

  const cap = Math.max(1, Math.min(10, Number(maxRequests || 10)));
  const probes = [
    { id: 'baseline', query: {} },
    { id: 'page_zero', query: { limit: '0', page: '0' } },
    { id: 'page_neg', query: { limit: '-1', page: '-5' } },
    { id: 'page_huge', query: { limit: '100000' } },
    { id: 'sort_unknown', query: { sort: '__nonexistent_sqa__' } },
  ];
  for (const p of Array.isArray(params) ? params.slice(0, 3) : []) {
    probes.push({ id: `param_${p}_quote`, query: { [p]: "O'Brien" } });
    probes.push({ id: `param_${p}_long`, query: { [p]: 'A'.repeat(260) } });
  }
  const batch = probes.slice(0, cap);
  const results = [];
  const findings = [];

  for (let i = 0; i < batch.length; i++) {
    const pr = batch[i];
    const target = new URL(base.href);
    for (const [k, v] of Object.entries(pr.query)) target.searchParams.set(k, v);
    const t0 = Date.now();
    try {
      const res = await fetch(target.href, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      });
      const ms = Date.now() - t0;
      const body = (await res.text()).slice(0, 2000);
      const flags = [];
      if (res.status >= 500) flags.push('5xx_crash');
      if (res.status === 200 && /"(?:error|exception|stackTrace|stack)"\s*:|"ok"\s*:\s*false/i.test(body)) flags.push('200_with_error');
      if (/SQLSTATE\[|SyntaxError:|TypeError:|ReferenceError:|Traceback \(most recent call last\)|at\s+\w+\s+\([^)]+:\d+:\d+\)/i.test(body)) flags.push('stack_trace_leak');
      if (ms > 2000) flags.push('slow_gt_2s');
      results.push({ id: pr.id, status: res.status, ms, flags });
      if (flags.length) {
        findings.push({ id: pr.id, severity: flags.includes('5xx_crash') || flags.includes('stack_trace_leak') ? 'critical' : 'major', status: res.status, ms, flags, query: pr.query });
      }
    } catch (e) {
      results.push({ id: pr.id, status: 0, ms: Date.now() - t0, flags: ['network_error'], error: String(e.message).slice(0, 120) });
    }
    if (i < batch.length - 1 && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }

  return {
    ok: true,
    url: base.href,
    executed: results.length,
    findingCount: findings.length,
    findings,
    results,
  };
}

export function formatApiFuzzRunText(res) {
  if (!res.ok) return `Error: ${res.error}`;
  const lines = [`Safe GET API fuzz on ${res.url}: ${res.executed} request(s), ${res.findingCount} finding(s).`];
  for (const r of res.results) {
    lines.push(`- [${r.id}] HTTP ${r.status} (${r.ms}ms)${r.flags.length ? ` ⚠ ${r.flags.join(', ')}` : ''}${r.error ? ` — ${r.error}` : ''}`);
  }
  return lines.join('\n');
}
