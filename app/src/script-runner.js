// Multi-layer automation script runner (vibe_run_script).
// Validates spec paths strictly inside app/tests/ or app/perf/ (no arbitrary shell commands),
// runs the appropriate CLI runner, masks secrets in output, updates the linked test case in
// app/testcases/<slug>.json, and classifies failures (locator/timing vs assertion/SLA/data).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { APP_ROOT } from './config.js';
import { loadLibrary, saveLibrary } from './library.js';
import { validateReadOnlySql } from './drivers/policies.js';
import { createGuard } from './guard.js';
import { lintSpecCode } from './spec-lint.js';
import { cacheLocator } from './skills/locator-cache.js';

const TESTS_DIR = path.join(APP_ROOT, 'tests');
const PERF_DIR = path.join(APP_ROOT, 'perf');

export function resolveSafeScriptPath(relPath, allowedBaseDirs = [TESTS_DIR, PERF_DIR]) {
  const cleaned = String(relPath || '').trim();
  if (!cleaned) throw new Error('scriptPath is required.');
  const abs = path.resolve(APP_ROOT, cleaned);
  const inside = allowedBaseDirs.some((base) => abs === base || abs.startsWith(base + path.sep));
  if (!inside) {
    throw new Error(`Script path must resolve strictly inside app/tests/ or app/perf/. Blocked: ${cleaned}`);
  }
  return abs;
}

export function classifyFailure(text, runner) {
  const s = String(text || '');
  if (runner === 'jmeter' || runner === 'k6') {
    if (/threshold|sla|p\(95\)|http_req_failed|error rate/i.test(s)) return 'sla_failure';
    if (/syntax|referenceerror|cannot find|parse error|jmx/i.test(s)) return 'script_error';
    return 'perf_error';
  }
  if (runner === 'sql-ro') return 'data_mismatch';
  if (/expect\(.*\)\.(to|not\.)|AssertionError|toHaveText|toBeVisible|toEqual|Expected:/i.test(s)) {
    return 'assertion_failure'; // Do NOT weaken assertion — log/update bug!
  }
  if (/strict mode violation|locator\.|waiting for|Timeout \d+ms exceeded|NoSuchElementException|not found|detached|Element is not/i.test(s)) {
    return 'locator_or_timing'; // Eligible for locator/wait-only heal (max 3 tries)
  }
  return 'runtime_error';
}

export function runScript(cfg, { scriptPath, runner = 'playwright-test', appOrSlug = '', caseId = '', env = 'dev' } = {}) {
  const abs = resolveSafeScriptPath(scriptPath);
  if (!fs.existsSync(abs)) return { ok: false, error: `Script file not found: ${scriptPath}` };

  if (runner === 'jmeter' || runner === 'k6') {
    if (env === 'prod' && !cfg?.perf?.allowProdLoad) {
      return { ok: false, error: 'Performance script execution on Production is hard-blocked by SuperQA.' };
    }
  }

  const guard = createGuard({ secrets: collectAllEnvSecrets(cfg) });
  const rel = path.relative(APP_ROOT, abs).replace(/\\/g, '/');
  let result;

  if (runner === 'playwright-test') {
    const source = fs.readFileSync(abs, 'utf8');
    const lint = lintSpecCode(source, rel);
    const hasSecretLeak = lint.issues.some((i) => i.rule === 'hardcoded-secret' || i.rule === 'fill-password-literal');
    if (hasSecretLeak) {
      return {
        ok: false,
        runner,
        scriptPath: rel,
        failureKind: 'policy_blocked',
        lint,
        error: 'Blocked: hardcoded secret literal detected in spec. Use getSecret("NAME", origin) from _helpers/secrets.ts.',
        summary: 'Blocked due to hardcoded secret literal in spec.',
        healingAllowed: false,
      };
    }
    const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const r = spawnSync(bin, ['playwright', 'test', rel, '--reporter=json'], {
      cwd: APP_ROOT, encoding: 'utf8', timeout: 180000,
    });
    const combined = guard.mask(`${r.stdout || ''}\n${r.stderr || ''}`);
    const parsed = tryParseJson(r.stdout);
    const ok = r.status === 0;
    const failureText = ok ? '' : extractPlaywrightFailure(parsed) || combined.slice(-2000);
    const lintNote = lint.warnings || lint.errors ? ` | Spec lint: ${lint.score}/100 (${lint.errors} error, ${lint.warnings} warn)` : ` | Spec lint: ${lint.score}/100`;
    result = {
      ok,
      runner,
      scriptPath: rel,
      exitCode: r.status ?? -1,
      failureKind: ok ? null : classifyFailure(failureText, runner),
      lint,
      summary: (ok ? 'Playwright test passed.' : failureText.slice(0, 1400)) + lintNote,
      healingAllowed: !ok && classifyFailure(failureText, runner) === 'locator_or_timing',
    };
    // Auto-cache verified semantic locators when a spec passes (Stagehand pattern)
    if (ok && appOrSlug) {
      let cachedCount = 0;
      for (const m of source.matchAll(/\.(getBy(?:Role|Label|Placeholder|TestId|Text)\([^)]+\))/g)) {
        const expr = m[1].slice(0, 100);
        const key = `${caseId || path.basename(rel, '.ts')}_${++cachedCount}`;
        if (cachedCount <= 12) cacheLocator(appOrSlug, key, expr);
      }
    }
  } else if (runner === 'k6') {
    const r = spawnSync('k6', ['run', rel], { cwd: APP_ROOT, encoding: 'utf8', timeout: 300000 });
    const out = guard.mask(`${r.stdout || ''}\n${r.stderr || ''}`);
    const ok = r.status === 0;
    result = {
      ok,
      runner,
      scriptPath: rel,
      exitCode: r.status ?? -1,
      failureKind: ok ? null : classifyFailure(out, runner),
      summary: r.error ? `k6 binary not found or failed to launch: ${r.error.message}` : out.slice(-1800),
      healingAllowed: !ok && classifyFailure(out, runner) === 'script_error',
    };
  } else if (runner === 'jmeter') {
    const jtl = path.join(APP_ROOT, 'runs', `jmeter-${Date.now()}.jtl`);
    const r = spawnSync('jmeter', ['-n', '-t', rel, '-l', jtl], { cwd: APP_ROOT, encoding: 'utf8', timeout: 300000 });
    const out = guard.mask(`${r.stdout || ''}\n${r.stderr || ''}`);
    const ok = r.status === 0;
    result = {
      ok,
      runner,
      scriptPath: rel,
      exitCode: r.status ?? -1,
      jtlPath: fs.existsSync(jtl) ? path.relative(APP_ROOT, jtl).replace(/\\/g, '/') : null,
      failureKind: ok ? null : classifyFailure(out, runner),
      summary: r.error ? `JMeter binary not found or failed to launch: ${r.error.message}` : out.slice(-1800),
      healingAllowed: false,
    };
  } else if (runner === 'bruno') {
    const r = spawnSync(process.platform === 'win32' ? 'bru.cmd' : 'bru', ['run', rel, '--env', env], { cwd: APP_ROOT, encoding: 'utf8', timeout: 120000 });
    const out = guard.mask(`${r.stdout || ''}\n${r.stderr || ''}`);
    const ok = r.status === 0;
    result = {
      ok,
      runner,
      scriptPath: rel,
      exitCode: r.status ?? -1,
      failureKind: ok ? null : classifyFailure(out, runner),
      summary: r.error ? `Bruno CLI (bru) not found: ${r.error.message}` : out.slice(-1800),
      healingAllowed: false,
    };
  } else if (runner === 'sql-ro') {
    const sql = fs.readFileSync(abs, 'utf8');
    const v = validateReadOnlySql(sql, { maxRows: cfg?.db?.maxRows ?? 100 });
    if (!v.ok) return { ok: false, runner, scriptPath: rel, failureKind: 'policy_blocked', error: v.reason, healingAllowed: false };
    return {
      ok: true,
      runner,
      scriptPath: rel,
      failureKind: null,
      summary: 'SQL read-only policy validation passed. Execute via your configured DBHub / db_readonly MCP driver to verify live rows.',
      healingAllowed: false,
    };
  } else if (runner === 'selenium' || runner === 'mobilewright' || runner === 'appium') {
    return {
      ok: false,
      runner,
      scriptPath: rel,
      failureKind: 'runner_external',
      summary: `Validated script path (${rel}). Run "${runner}" suites via the configured ${runner} MCP driver or project CLI.`,
      healingAllowed: false,
    };
  } else {
    return { ok: false, error: `Unknown runner "${runner}". Supported: playwright-test, selenium, appium, mobilewright, jmeter, k6, sql-ro, bruno.` };
  }

  // Update linked test case record if appOrSlug + caseId provided
  if (appOrSlug && caseId) {
    try {
      const lib = loadLibrary(appOrSlug, cfg);
      const tc = lib.cases.find((c) => c.id === caseId);
      if (tc) {
        tc.scriptPath = rel;
        tc.runner = runner;
        tc.status = result.ok ? 'automated' : 'broken';
        tc.lastResult = { ok: result.ok, at: new Date().toISOString(), failureKind: result.failureKind, summary: result.summary.slice(0, 300) };
        tc.updatedAt = new Date().toISOString();
        saveLibrary(lib);
      }
    } catch { /* non-fatal */ }
  }

  return result;
}

function collectAllEnvSecrets(cfg) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('SECRET_') && v) out[k.slice(7)] = v;
  }
  return out;
}

function tryParseJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}

function extractPlaywrightFailure(report) {
  if (!report?.suites) return '';
  const errs = [];
  const walk = (suite) => {
    for (const spec of suite.specs || []) {
      for (const test of spec.tests || []) {
        for (const r of test.results || []) {
          if (r.error?.message) errs.push(`${spec.title}: ${r.error.message}`);
        }
      }
    }
    for (const child of suite.suites || []) walk(child);
  };
  for (const s of report.suites) walk(s);
  return errs.join('\n');
}
