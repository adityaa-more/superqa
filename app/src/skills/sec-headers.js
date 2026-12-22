// Distilled from projectdiscovery/nuclei (~29k stars):
// Pure-JS, read-only HTTP security header, cookie flag, CORS, and info-leak scanner.
// Zero external binaries, zero exploit payloads — safe GET/HEAD inspection only.
import { originAllowed, safeOrigin } from '../drivers/policies.js';

export async function runSecHeaderScan({ url, allowedOrigins = [], env = 'dev' } = {}) {
  let parsed;
  try { parsed = new URL(String(url || '').trim()); } catch {
    return { ok: false, error: 'Provide a valid http(s) URL.' };
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    return { ok: false, error: 'Only http:// and https:// URLs are supported.' };
  }
  if (allowedOrigins.length && !originAllowed(parsed.href, allowedOrigins)) {
    return { ok: false, error: `Origin ${safeOrigin(parsed.href)} is outside allowedOrigins.` };
  }

  let res;
  try {
    res = await fetch(parsed.href, {
      method: 'GET',
      redirect: 'manual',
      headers: { Origin: 'https://sqa-cors-check.invalid' },
      signal: AbortSignal.timeout(10000),
    });
  } catch (e) {
    return { ok: false, error: `Fetch failed: ${e.message}` };
  }

  const h = (name) => res.headers.get(name) || '';
  const isHttps = parsed.protocol === 'https:';
  const findings = [];

  const checkHeader = (name, severity, title, detail, missingOnly = true) => {
    const val = h(name);
    if (missingOnly ? !val : !!val) {
      findings.push({ id: `hdr_${name.toLowerCase()}`, severity, category: 'security', title, detail: val ? `${name}: ${val}` : detail });
    }
  };

  checkHeader('content-security-policy', 'major', 'Missing Content-Security-Policy (CSP) header', 'Add a CSP header to mitigate XSS and unauthorized script/data injection.');
  if (isHttps) {
    checkHeader('strict-transport-security', 'major', 'Missing Strict-Transport-Security (HSTS) header', 'HTTPS site should send HSTS (e.g. max-age=31536000; includeSubDomains).');
  }
  checkHeader('x-content-type-options', 'minor', 'Missing X-Content-Type-Options: nosniff', 'Prevents MIME-type sniffing attacks.');
  if (!h('x-frame-options') && !/frame-ancestors/i.test(h('content-security-policy'))) {
    findings.push({ id: 'hdr_clickjacking', severity: 'minor', category: 'security', title: 'No clickjacking protection (X-Frame-Options / frame-ancestors)', detail: 'Set X-Frame-Options: DENY/SAMEORIGIN or CSP frame-ancestors.' });
  }
  checkHeader('referrer-policy', 'cosmetic', 'Missing Referrer-Policy header', 'Recommended: strict-origin-when-cross-origin.');
  checkHeader('permissions-policy', 'cosmetic', 'Missing Permissions-Policy header', 'Explicitly restrict unused browser APIs (camera, mic, geolocation).');

  // Info disclosure headers
  for (const leak of ['x-powered-by', 'x-aspnet-version', 'x-runtime']) {
    if (h(leak)) {
      findings.push({ id: `leak_${leak}`, severity: 'cosmetic', category: 'security', title: `Server tech leak header "${leak}"`, detail: `${leak}: ${h(leak)} exposes backend stack details.` });
    }
  }
  const serverHdr = h('server');
  if (serverHdr && /\d+\.\d+/.test(serverHdr)) {
    findings.push({ id: 'leak_server_version', severity: 'cosmetic', category: 'security', title: 'Server header reveals version number', detail: `server: ${serverHdr}` });
  }

  // CORS misconfiguration check
  const acao = h('access-control-allow-origin');
  const acac = h('access-control-allow-credentials').toLowerCase();
  if ((acao === '*' || acao === 'https://sqa-cors-check.invalid') && acac === 'true') {
    findings.push({ id: 'cors_cred_reflect', severity: 'critical', category: 'security', title: 'Dangerous CORS reflection with credentials enabled', detail: `ACAO="${acao}" with ACAC="true" allows arbitrary origins to read authenticated responses.` });
  } else if (acao === 'https://sqa-cors-check.invalid') {
    findings.push({ id: 'cors_origin_reflect', severity: 'major', category: 'security', title: 'CORS reflects untrusted Origin header', detail: `Server echoed arbitrary Origin "${acao}".` });
  }

  // Set-Cookie security flags
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (h('set-cookie') ? [h('set-cookie')] : []);
  for (const raw of setCookies) {
    const cname = raw.split('=')[0].trim();
    const missing = [];
    if (!/;\s*httponly/i.test(raw)) missing.push('HttpOnly');
    if (isHttps && !/;\s*secure/i.test(raw)) missing.push('Secure');
    if (!/;\s*samesite=/i.test(raw)) missing.push('SameSite');
    if (missing.length) {
      findings.push({ id: `cookie_${cname}`, severity: missing.includes('HttpOnly') ? 'major' : 'minor', category: 'security', title: `Cookie "${cname}" missing flags: ${missing.join(', ')}`, detail: 'Session/sensitive cookies should set HttpOnly, Secure (HTTPS), and SameSite.' });
    }
  }

  // Optional non-destructive debug/cache note
  const cc = h('cache-control');
  if (/no-store/i.test(cc) === false && env !== 'dev' && /login|auth|account|profile|order/i.test(parsed.pathname)) {
    findings.push({ id: 'cache_sensitive', severity: 'minor', category: 'security', title: 'Sensitive route missing Cache-Control: no-store', detail: `Path ${parsed.pathname} returned cache-control="${cc || '(none)'}".` });
  }

  const score = Math.max(0, 100 - findings.reduce((acc, f) => acc + ({ critical: 35, major: 15, minor: 8, cosmetic: 3 }[f.severity] || 5), 0));
  return {
    ok: true,
    url: parsed.href,
    status: res.status,
    score,
    findingCount: findings.length,
    findings,
  };
}

export function formatSecScanText(res) {
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.findingCount) return `Security header/CORS/cookie scan clean on ${res.url} (HTTP ${res.status}, score ${res.score}/100).`;
  return [
    `Security hygiene scan on ${res.url} (HTTP ${res.status}, score ${res.score}/100, ${res.findingCount} finding(s)):`,
    ...res.findings.map((f) => `- [${f.severity.toUpperCase()}] ${f.title}: ${f.detail}`),
  ].join('\n');
}
