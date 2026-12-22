// Per-layer safety policies enforced in plain code before ANY external MCP tool executes.
// Shared secret masking and placeholder injection live in guard.js.
import path from 'node:path';

const WEB_DENY_TOOLS = new Set([
  'browser_evaluate', 'browser_run_code', 'browser_run_code_unsafe', 'browser_drag',
  'browser_close', 'execute_script', 'run_script',
]);

const MOBILE_DENY_TOOLS = new Set([
  'appium_mobile_file', 'appium_mobile_device_control', 'appium_mobile_permissions',
  'prepare_ios_simulator', 'appium_prepare_ios_real_device', 'appium_driver_settings',
]);

// SQL write / transaction-escape keywords blocked in read-only DB mode.
const SQL_FORBIDDEN_RE = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|MERGE|GRANT|REVOKE|COMMIT|ROLLBACK|SAVEPOINT|BEGIN|START\s+TRANSACTION|EXEC|EXECUTE|CALL|COPY|LOAD\s+DATA|ATTACH|DETACH|VACUUM|REINDEX|PRAGMA\s+\w+\s*=|INTO\s+OUTFILE|PG_TERMINATE_BACKEND)\b/i;
const SQL_ALLOW_START_RE = /^\s*(SELECT|WITH|EXPLAIN|SHOW|DESCRIBE|DESC|PRAGMA\s+(table_info|table_list|index_list|foreign_key_list))\b/i;
const MONGO_WRITE_RE = /\b(insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|drop|dropDatabase|dropCollection|replaceOne|createIndex|dropIndex|renameCollection|bulkWrite|findOneAndDelete|findOneAndUpdate|findOneAndReplace)\b/i;

const PERF_EXEC_DANGER_RE = /\b(rm\s+-rf|curl\s+|wget\s+|powershell|cmd\.exe|bash\s+-c|sh\s+-c)\b/i;

export function stripSqlComments(sql) {
  return String(sql || '')
    .replace(/--[^\n\r]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

// Defense-in-depth read-only SQL check. Always pair with a DB-level SELECT-only role!
export function validateReadOnlySql(rawSql, { maxRows = 100 } = {}) {
  const original = String(rawSql || '').trim();
  if (!original) return { ok: false, reason: 'Empty SQL query.' };
  const cleaned = stripSqlComments(original).trim();
  if (!cleaned) return { ok: false, reason: 'SQL query contains only comments.' };
  const withoutTrailing = cleaned.replace(/;+\s*$/, '');
  if (withoutTrailing.includes(';')) {
    return { ok: false, reason: 'Multi-statement SQL (semicolon) is blocked to prevent read-only transaction escape (e.g. COMMIT; DROP ...).' };
  }
  if (!SQL_ALLOW_START_RE.test(withoutTrailing)) {
    return { ok: false, reason: 'Only read-only queries (SELECT, WITH, EXPLAIN, SHOW, DESCRIBE) are allowed.' };
  }
  const hit = withoutTrailing.match(SQL_FORBIDDEN_RE);
  if (hit) {
    return { ok: false, reason: `SQL keyword "${hit[0]}" is blocked in read-only DB testing mode.` };
  }
  return { ok: true, maxRows };
}

export function checkPolicy({
  policy,
  tool,
  args = {},
  env = 'dev',
  allowedOrigins = [],
  allowedApps = [],
  dangerRe = null,
  describe = () => tool,
  limits = {},
  appRoot = '',
}) {
  // 1. Web & Diagnostics (Playwright / Selenium / DevTools / Axe / Lighthouse)
  if (policy === 'web' || policy === 'diagnostics') {
    if (WEB_DENY_TOOLS.has(tool)) {
      return { ok: false, kind: 'blocked', reason: `Tool "${tool}" is disabled in SuperQA guarded testing.` };
    }
    const urlArg = args.url || args.href;
    if ((/navigate|goto|open|tabs/i.test(tool)) && urlArg && /^https?:/i.test(urlArg)) {
      if (!originAllowed(urlArg, allowedOrigins)) {
        return { ok: false, kind: 'blocked', reason: `Outside allowed origins (${safeOrigin(urlArg)}). Allowed: ${allowedOrigins.join(', ')}` };
      }
    }
    if (/file_upload/i.test(tool) && env === 'prod') {
      return { ok: false, kind: 'blocked', reason: 'File uploads are off on Production.' };
    }
    if (policy === 'diagnostics' && /(cookie|storage|intercept|emulate_offline|throttle)/i.test(tool) && env === 'prod') {
      return { ok: false, kind: 'blocked', reason: `State-mutating diagnostic "${tool}" is off on Production.` };
    }
    if (policy === 'web' && /(click|select_option|fill_form|type)/i.test(tool) && dangerRe) {
      if (/type/i.test(tool) && !args.submit) return { ok: true };
      const label = describe(tool, args);
      const hit = label.match(dangerRe);
      if (hit) {
        if (env === 'prod') return { ok: false, kind: 'blocked', reason: `"${hit[0]}" actions are never allowed on Production.`, label };
        return { ok: false, kind: 'danger', reason: `This looks like a "${hit[0]}" action.`, label };
      }
    }
    return { ok: true };
  }

  // 2. Mobile (Appium / Mobilewright / Maestro)
  if (policy === 'mobile') {
    if (MOBILE_DENY_TOOLS.has(tool)) {
      return { ok: false, kind: 'blocked', reason: `Mobile admin tool "${tool}" is blocked by SuperQA safety policy.` };
    }
    const pkg = args.appId || args.bundleId || args.appPackage || args.package;
    if (pkg && allowedApps.length && !allowedApps.includes(pkg)) {
      return { ok: false, kind: 'blocked', reason: `App "${pkg}" is not in allowedApps (${allowedApps.join(', ')}).` };
    }
    if (/uninstall|reset|wipe|clear_data|shell/i.test(tool + ' ' + JSON.stringify(args.action || ''))) {
      return { ok: false, kind: 'blocked', reason: `Destructive mobile action blocked (${tool}).` };
    }
    if (/(click|tap|press|gesture|set_value|perform_actions)/i.test(tool) && dangerRe) {
      const label = describe(tool, args);
      const hit = label.match(dangerRe);
      if (hit) {
        if (env === 'prod') return { ok: false, kind: 'blocked', reason: `"${hit[0]}" mobile actions are never allowed on Production.`, label };
        return { ok: false, kind: 'danger', reason: `Mobile action looks like "${hit[0]}".`, label };
      }
    }
    return { ok: true };
  }

  // 3. Performance (JMeter / k6)
  if (policy === 'perf') {
    const isRun = /(run|execute|start|load)/i.test(tool);
    if (env === 'prod' && isRun) {
      return { ok: false, kind: 'blocked', reason: 'Load testing against Production is hard-blocked by SuperQA. Use dev or staging.' };
    }
    const maxVus = Number(limits.maxVus ?? 50);
    const maxDurationSec = Number(limits.maxDurationSec ?? 300);
    const vus = Number(args.vus ?? args.threads ?? args.users ?? args.concurrency ?? 0);
    if (vus > maxVus) {
      return { ok: false, kind: 'blocked', reason: `Requested ${vus} VUs/threads exceeds safety cap (${maxVus}). Raise perf.maxVus in superqa.config.json if intentional.` };
    }
    const durationSec = parseDurationSeconds(args.duration ?? args.durationSec ?? 0);
    if (durationSec > maxDurationSec) {
      return { ok: false, kind: 'blocked', reason: `Requested duration (${durationSec}s) exceeds safety cap (${maxDurationSec}s).` };
    }
    const targetUrl = args.url || args.targetUrl || args.baseUrl;
    if (targetUrl && /^https?:/i.test(targetUrl) && allowedOrigins.length && !originAllowed(targetUrl, allowedOrigins)) {
      return { ok: false, kind: 'blocked', reason: `Load target ${safeOrigin(targetUrl)} is outside allowedOrigins (${allowedOrigins.join(', ')}).` };
    }
    const scriptPath = args.scriptPath || args.file || args.testPlan || args.jmx;
    if (scriptPath && appRoot) {
      const perfRoot = path.resolve(appRoot, 'perf');
      const resolved = path.resolve(appRoot, String(scriptPath));
      if (!resolved.startsWith(perfRoot + path.sep) && resolved !== perfRoot) {
        return { ok: false, kind: 'blocked', reason: `Performance scripts must stay inside app/perf/. Blocked path: ${scriptPath}` };
      }
    }
    const rawStr = JSON.stringify(args);
    if (PERF_EXEC_DANGER_RE.test(rawStr)) {
      return { ok: false, kind: 'blocked', reason: 'Suspicious shell command fragment blocked in performance test arguments.' };
    }
    if (isRun && vus > Math.max(10, Math.floor(maxVus * 0.5))) {
      return { ok: false, kind: 'danger', reason: `Load test requests ${vus} concurrent VUs/threads on ${env}.`, label: `${tool} (${vus} VUs)` };
    }
    return { ok: true };
  }

  // 4. Database (DBHub / mcp-db-read-only / dblens-mcp)
  if (policy === 'db') {
    const rawDsn = args.dsn || args.connectionString || args.uri || args.url;
    if (rawDsn && /^[a-z+]+:\/\//i.test(String(rawDsn))) {
      return { ok: false, kind: 'blocked', reason: 'Passing raw database connection strings from AI is blocked. Use a configured connection alias.' };
    }
    const sql = args.sql || args.query || args.statement;
    if (typeof sql === 'string' && !/mongo|find|aggregate/i.test(tool)) {
      const v = validateReadOnlySql(sql, { maxRows: limits.maxRows ?? 100 });
      if (!v.ok) return { ok: false, kind: 'blocked', reason: v.reason };
    }
    if (MONGO_WRITE_RE.test(JSON.stringify(args)) || /(insert|update|delete|drop|write|exec|mutate)/i.test(tool)) {
      return { ok: false, kind: 'blocked', reason: `Write/mutating DB operation "${tool}" is blocked in read-only mode.` };
    }
    return { ok: true };
  }

  // 5. API (Bruno / Postman / OpenAPI)
  if (policy === 'api') {
    const urlArg = args.url || args.endpoint;
    if (urlArg && /^https?:/i.test(urlArg) && allowedOrigins.length && !originAllowed(urlArg, allowedOrigins)) {
      return { ok: false, kind: 'blocked', reason: `API endpoint ${safeOrigin(urlArg)} is outside allowedOrigins.` };
    }
    const method = String(args.method || '').toUpperCase();
    if (env === 'prod' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return { ok: false, kind: 'blocked', reason: `HTTP ${method} is blocked on Production (read-only GET/HEAD only).` };
    }
    if (method === 'DELETE' || (dangerRe && urlArg && dangerRe.test(urlArg))) {
      return { ok: false, kind: 'danger', reason: `Potentially destructive API call: ${method || 'CALL'} ${urlArg || ''}`, label: `${method} ${urlArg}` };
    }
    return { ok: true };
  }

  // 6. API Fuzzing (Schemathesis) — dev/staging only
  if (policy === 'api-fuzz') {
    if (env === 'prod') {
      return { ok: false, kind: 'blocked', reason: 'API fuzzing (Schemathesis) is hard-blocked on Production. Use dev or staging.' };
    }
    const urlArg = args.url || args.targetUrl || args.baseUrl || args.schema;
    if (urlArg && /^https?:/i.test(urlArg) && allowedOrigins.length && !originAllowed(urlArg, allowedOrigins)) {
      return { ok: false, kind: 'blocked', reason: `Fuzz target ${safeOrigin(urlArg)} is outside allowedOrigins (${allowedOrigins.join(', ')}).` };
    }
    const maxExamples = Number(args.maxExamples ?? args.examples ?? 0);
    if (maxExamples > 200) {
      return { ok: false, kind: 'blocked', reason: `Requested ${maxExamples} fuzz examples exceeds safety cap (200).` };
    }
    return { ok: true };
  }

  // 7. Security Hygiene Scanning (Nuclei) — non-intrusive templates, dev/staging only
  if (policy === 'security') {
    if (env === 'prod') {
      return { ok: false, kind: 'blocked', reason: 'Active security scanning (Nuclei) is hard-blocked on Production. Use dev or staging.' };
    }
    const urlArg = args.url || args.target || args.targetUrl;
    if (urlArg && /^https?:/i.test(urlArg) && allowedOrigins.length && !originAllowed(urlArg, allowedOrigins)) {
      return { ok: false, kind: 'blocked', reason: `Scan target ${safeOrigin(urlArg)} is outside allowedOrigins (${allowedOrigins.join(', ')}).` };
    }
    const raw = JSON.stringify(args).toLowerCase();
    if (/\b(exploit|dos|ddos|brute|intrusive|fuzz|sqli|rce)\b/.test(raw)) {
      return { ok: false, kind: 'blocked', reason: 'Intrusive/exploit/DoS templates are blocked by SuperQA. Use safe headers/misconfig/exposure tags only.' };
    }
    return { ok: true };
  }

  return { ok: true };
}

function parseDurationSeconds(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = String(v || '').trim().toLowerCase();
  if (!s) return 0;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|hr)?$/);
  if (!m) return 0;
  const n = Number(m[1]);
  if (m[2] === 'm' || m[2] === 'min') return n * 60;
  if (m[2] === 'h' || m[2] === 'hr') return n * 3600;
  return n;
}

export function originAllowed(url, origins) {
  try {
    const o = new URL(url).origin;
    return origins.includes(o);
  } catch { return /^about:blank$/i.test(url); }
}

export function safeOrigin(url) {
  try { return new URL(url).origin; } catch { return String(url).slice(0, 60); }
}
