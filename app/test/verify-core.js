// Zero-token verification suite for SuperQA MCP-first multi-tool core.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, loadConfig } from '../src/config.js';
import {
  buildHuntContext,
  exportBugs,
  loadLibrary,
  normalizeLibrary,
  promoteBug,
  recordBug,
  saveLibrary,
  validateSuggestedCase,
} from '../src/library.js';
import { checkPolicy, validateReadOnlySql } from '../src/drivers/policies.js';
import { listDriverStatuses, resolveProfileDrivers } from '../src/drivers/registry.js';
import { createGuard, hideSecretsInGoal } from '../src/guard.js';
import { validateInput } from '../src/session.js';
import { classifyFailure, resolveSafeScriptPath } from '../src/script-runner.js';
import { buildHuntCharter, computeRigorScore, HUNT_MODES, resolveHuntMode } from '../src/bug-hunter.js';
import { compressSnapshot, scanConsoleText, scanNetworkText, scanSnapshotText } from '../src/passive-scanner.js';
import { formatPayloadsText, getNaughtyPayloads, NAUGHTY_CATEGORIES, NAUGHTY_STRINGS } from '../src/naughty-strings.js';
import { lintSpecCode } from '../src/spec-lint.js';
import { generateShrinkCandidates } from '../src/skills/shrinker.js';
import { generateApiFuzzPlan, runApiFuzzGet } from '../src/skills/api-fuzzer.js';
import { generateChaosPlan } from '../src/skills/chaos-plan.js';
import { createLoopDetector } from '../src/skills/locator-cache.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  PASS  ${name}`); };

console.log('\nSuperQA core verification\n');

// 1. Backward-compatible migration of existing library (read-only copy check)
test('existing uat-ws-arihantplus-com.json normalizes cleanly without loss', () => {
  const lib = loadLibrary('uat-ws-arihantplus-com');
  assert.ok(lib.cases.length >= 4, 'expected existing cases preserved');
  assert.ok(Array.isArray(lib.modules) && lib.modules.length >= 1);
  assert.ok(Array.isArray(lib.bugs));
  assert.equal(lib.cases[0].layer, 'web');
  assert.equal(lib.cases[0].driver, 'playwright');
});

// 2. Hard Bug vs Regression hygiene gate
test('hygiene gate rejects cosmetic typos and element refs', () => {
  const r1 = validateSuggestedCase({ title: "Typo 'Procede' on button", steps: ['Open page'], expected: 'Proceed', suite: 'regression' });
  assert.equal(r1.ok, false);
  const r2 = validateSuggestedCase({ title: 'Login button works', steps: ['Click e12'], expected: 'Logged in', suite: 'regression' });
  assert.equal(r2.ok, false);
  const r3 = validateSuggestedCase({ title: 'Login rejects wrong password', steps: ['Open login', 'Enter wrong password'], expected: 'Error shown', suite: 'regression' });
  assert.equal(r3.ok, true);
});

// 3. Bug -> explicit promote round-trip (temp slug cleaned up)
test('bug stays out of cases[] until explicitly promoted', () => {
  const slug = 'verify-tmp-suite';
  const file = path.join(APP_ROOT, 'testcases', `${slug}.json`);
  try {
    saveLibrary(normalizeLibrary({ app: 'https://verify.local', slug }));
    const logged = recordBug(slug, { title: 'Typo on CTA', severity: 'cosmetic', layer: 'web', expected: 'Buy', actual: 'Byu', module: 'cart' });
    assert.equal(logged.action, 'created');
    let lib = loadLibrary(slug);
    assert.equal(lib.bugs.length, 1);
    assert.equal(lib.cases.length, 0);
    const promoted = promoteBug(slug, logged.bug.id);
    assert.equal(promoted.action, 'promoted');
    lib = loadLibrary(slug);
    assert.equal(lib.cases.length, 1);
    assert.equal(lib.bugs[0].promotedCaseId, promoted.case.id);
    const ctx = buildHuntContext(slug);
    assert.ok(ctx.summaryText.includes('cart'));
  } finally {
    if (fs.existsSync(file)) fs.rmSync(file);
  }
});

// 4. Multi-tool Driver Registry & profiles
test('driver registry lists all layers & resolves profiles', () => {
  const cfg = loadConfig();
  const list = listDriverStatuses(cfg);
  const ids = list.map((d) => d.id);
  for (const need of ['playwright', 'selenium', 'devtools', 'appium', 'mobilewright', 'jmeter', 'k6', 'dbhub', 'db_readonly', 'bruno']) {
    assert.ok(ids.includes(need), `missing driver ${need}`);
  }
  assert.deepEqual(resolveProfileDrivers(cfg, 'web+db'), ['playwright', 'dbhub']);
  assert.deepEqual(resolveProfileDrivers(cfg, 'perf-k6'), ['k6']);
  assert.deepEqual(resolveProfileDrivers(cfg, 'mobilewright'), ['mobilewright']);
});

// 5. DB read-only defense-in-depth (blocks COMMIT; DROP escape)
test('SQL read-only validator blocks multi-statement & writes', () => {
  assert.equal(validateReadOnlySql('SELECT id, total FROM orders LIMIT 10').ok, true);
  assert.equal(validateReadOnlySql('SELECT 1; COMMIT; DROP TABLE users;').ok, false);
  assert.equal(validateReadOnlySql('DELETE FROM users WHERE id = 1').ok, false);
  assert.equal(validateReadOnlySql('UPDATE orders SET status = "paid"').ok, false);
  assert.equal(validateReadOnlySql('/* bypass */ INSERT INTO logs VALUES (1)').ok, false);
  const rawDsn = checkPolicy({ policy: 'db', tool: 'query', args: { dsn: 'postgres://user:pass@host/db' } });
  assert.equal(rawDsn.ok, false);
});

// 6. Performance guard (prod hard-block, VU cap, script path confinement)
test('perf policy hard-blocks prod and caps VUs/path', () => {
  const p1 = checkPolicy({ policy: 'perf', tool: 'run_load_test', args: { vus: 5 }, env: 'prod' });
  assert.equal(p1.ok, false);
  const p2 = checkPolicy({ policy: 'perf', tool: 'run_load_test', args: { vus: 500 }, env: 'staging', limits: { maxVus: 50 } });
  assert.equal(p2.ok, false);
  const p3 = checkPolicy({ policy: 'perf', tool: 'run_load_test', args: { scriptPath: '../../etc/passwd' }, env: 'dev', appRoot: APP_ROOT });
  assert.equal(p3.ok, false);
  const p4 = checkPolicy({ policy: 'perf', tool: 'run_load_test', args: { vus: 10, duration: '30s' }, env: 'dev', limits: { maxVus: 50, maxDurationSec: 300 } });
  assert.equal(p4.ok, true);
});

// 7. Mobile guard (package allowlist & destructive actions)
test('mobile policy blocks foreign apps & uninstall', () => {
  const m1 = checkPolicy({ policy: 'mobile', tool: 'appium_app_lifecycle', args: { appId: 'com.other.app' }, allowedApps: ['com.example.app'] });
  assert.equal(m1.ok, false);
  const m2 = checkPolicy({ policy: 'mobile', tool: 'appium_mobile_device_control', args: { action: 'reset' } });
  assert.equal(m2.ok, false);
});

// 8. Secret masking (including Bearer tokens)
test('guard masks secrets and Bearer tokens', () => {
  const g = createGuard({ secrets: { PASSWORD: 'MySuperSecretPassword1!' } });
  const out = g.mask('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig pass=MySuperSecretPassword1!');
  assert.ok(!out.includes('MySuperSecretPassword1!'));
  assert.ok(!out.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(out.includes('{{secret:PASSWORD}}'));
  assert.ok(out.includes('[REDACTED]'));
});

// 9. Script runner path confinement & failure classification
test('script runner confines paths and classifies failures honestly', () => {
  assert.throws(() => resolveSafeScriptPath('../src/config.js'));
  assert.equal(classifyFailure('expect(locator).toHaveText("₹798") failed', 'playwright-test'), 'assertion_failure');
  assert.equal(classifyFailure('Timeout 8000ms exceeded waiting for locator', 'playwright-test'), 'locator_or_timing');
  assert.equal(classifyFailure('threshold p(95)<500 crossed', 'k6'), 'sla_failure');
});

// 10. Adversarial Hunt Charter generation per layer & prod safety trim
test('hunt charter tailors probes per layer and enforces safe prod mode', () => {
  const web = buildHuntCharter({ layer: 'web', env: 'dev' });
  assert.ok(web.probes.length >= 6);
  assert.ok(web.probes.some((p) => p.id === 'state_race'));
  assert.ok(web.probes.some((p) => p.id === 'silent_runtime'));
  assert.ok(web.probes.some((p) => p.id === 'security_hygiene'));

  const db = buildHuntCharter({ layer: 'db', env: 'dev' });
  assert.ok(db.probes.some((p) => p.id === 'db_integrity'));

  const prod = buildHuntCharter({ layer: 'web', env: 'prod' });
  assert.equal(prod.targetDepth, 'safe-read-only-high');
  const race = prod.probes.find((p) => p.id === 'state_race');
  assert.ok(race.items.every((i) => !/add-to-cart|duplicate records/i.test(i)));
});

// 11. Zero-AI passive defect scanner detects subtle leaks & silent runtime issues
test('passive scanner detects UI leaks, sensitive URLs, console errors & N+1 bursts', () => {
  const snap = [
    '- text: Total NaN',
    '- text: User [object Object]',
    '- text: Created Invalid Date',
    '- text: Welcome undefined',
    '- text: "auth.login.submit_btn"',
    '- button [ref=e12]',
  ].join('\n');
  const sFindings = scanSnapshotText(snap, 'https://app.test/login?token=abc123SECRET');
  const codes = new Set(sFindings.map((f) => f.code));
  for (const c of ['leaked_nan', 'leaked_object', 'leaked_invalid_date', 'leaked_undefined', 'untranslated_key', 'a11y_unlabeled', 'sensitive_query_param']) {
    assert.ok(codes.has(c), `missing passive finding ${c}`);
  }
  assert.ok(!JSON.stringify(sFindings).includes('abc123SECRET'), 'sensitive query value must be redacted');

  const cFindings = scanConsoleText('[ERROR] Uncaught TypeError: Cannot read properties of null\n[WARNING] CSP violation\n[WARNING] Deprecated API\n[WARNING] Slow', 'https://app.test/');
  assert.ok(cFindings.some((f) => f.code === 'console_errors'));
  assert.ok(cFindings.some((f) => f.code === 'console_warnings'));

  const net = [
    'GET https://app.test/api/items => [500]',
    'GET https://app.test/api/user => [200]',
    'GET https://app.test/api/user => [200]',
    'GET https://app.test/api/user => [200]',
    'GET https://app.test/api/user => [200]',
  ].join('\n');
  const nFindings = scanNetworkText(net, 'https://app.test/');
  assert.ok(nFindings.some((f) => f.code === 'network_failures'));
  assert.ok(nFindings.some((f) => f.code === 'network_burst_n_plus_1'));
});

// 12. Rigor score flags shallow 0-bug runs and rewards deep hunts
test('rigor score flags shallow 0-bug run and rewards full charter hunt', () => {
  const charter = buildHuntCharter({ layer: 'web', env: 'dev' });
  const shallow = computeRigorScore({ huntCharter: charter, checks: [{ status: 'pass' }], bugs: [], passiveFindings: [], deepScanned: false });
  assert.equal(shallow.grade, 'SURFACE');
  assert.equal(shallow.isSurfaceOnly, true);
  assert.ok(shallow.advisory.includes('LOW RIGOR'));

  const deepCharter = buildHuntCharter({ layer: 'web', env: 'dev' });
  for (const p of deepCharter.probes) p.status = 'tested';
  const deep = computeRigorScore({
    huntCharter: deepCharter,
    checks: Array.from({ length: 9 }, () => ({ status: 'pass' })),
    bugs: [],
    passiveFindings: [],
    deepScanned: true,
  });
  assert.equal(deep.grade, 'DEEP');
  assert.equal(deep.isSurfaceOnly, false);
  assert.equal(deep.score, 100);
});

// 13. Curated safe naughty-strings dataset & OWASP WSTG mapping
test('naughty-strings pack returns categorized safe payloads', () => {
  const all = getNaughtyPayloads('all');
  assert.ok(all.length >= 30);
  for (const cat of NAUGHTY_CATEGORIES.filter((c) => c !== 'all')) {
    assert.ok(getNaughtyPayloads(cat).length >= 2, `category ${cat} should have payloads`);
  }
  const reflection = getNaughtyPayloads('reflection');
  assert.ok(reflection.every((p) => !/<script/i.test(p.value)), 'reflection markers must stay inert');
  // Limit edge cases & case-insensitivity
  assert.equal(getNaughtyPayloads('all', 0).length, 1);
  assert.equal(getNaughtyPayloads('all', -5).length, 1);
  assert.equal(getNaughtyPayloads('all', 'abc').length, all.length);
  assert.equal(getNaughtyPayloads('all', 999).length, NAUGHTY_STRINGS.length);
  assert.equal(getNaughtyPayloads('UNICODE').length, getNaughtyPayloads('unicode').length);
  assert.deepEqual(getNaughtyPayloads('nonexistent'), []);
  // Immutability & formatting
  assert.ok(Object.isFrozen(NAUGHTY_STRINGS));
  assert.ok(Object.isFrozen(NAUGHTY_CATEGORIES));
  assert.ok(Object.isFrozen(NAUGHTY_STRINGS[0]));
  assert.match(formatPayloadsText(reflection), /^-\s+\[reflection\/x1\]/m);
});

// 14. Playwright E2E spec linter (QASkills rules)
test('spec-lint flags hardcoded secrets, sleeps, XPath, snapshot refs & missing assertions', () => {
  const bad = [
    `test('bad', async ({ page }) => {`,
    `  const password = "SuperSecretValue!";`,
    `  await page.waitForTimeout(500);`,
    `  await page.locator('//div/button').click();`,
    `  await page.click('ref=e12');`,
    `});`,
  ].join('\n');
  const r = lintSpecCode(bad, 'tests/web/bad.spec.ts');
  assert.equal(r.ok, false);
  const rules = new Set(r.issues.map((i) => i.rule));
  for (const req of ['hardcoded-secret', 'wait-for-timeout', 'xpath-selector', 'snapshot-ref-leak', 'missing-assertion']) {
    assert.ok(rules.has(req), `expected lint rule ${req}`);
  }

  const good = [
    `test('good', async ({ page }) => {`,
    `  const pass = getSecret('PASSWORD', 'https://app.test');`,
    `  await page.getByLabel('Password').fill(pass);`,
    `  await page.getByRole('button', { name: 'Sign in' }).click();`,
    `  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();`,
    `});`,
  ].join('\n');
  const rg = lintSpecCode(good, 'tests/web/good.spec.ts');
  assert.equal(rg.ok, true);
  assert.equal(rg.score, 100);
});

// 15. New famous drivers (maestro, schemathesis, nuclei) + strict prod guards
test('registry and policies cover maestro, schemathesis, and nuclei safely', () => {
  const cfg = loadConfig();
  const ids = listDriverStatuses(cfg).map((d) => d.id);
  for (const id of ['maestro', 'schemathesis', 'nuclei']) {
    assert.ok(ids.includes(id), `missing driver ${id}`);
  }
  assert.deepEqual(resolveProfileDrivers(cfg, 'mobile-maestro'), ['maestro']);
  assert.deepEqual(resolveProfileDrivers(cfg, 'api-fuzz'), ['schemathesis']);
  assert.deepEqual(resolveProfileDrivers(cfg, 'sec-scan'), ['nuclei']);

  assert.equal(checkPolicy({ policy: 'api-fuzz', tool: 'fuzz', args: { url: 'https://prod.example.com' }, env: 'prod' }).ok, false);
  assert.equal(checkPolicy({ policy: 'api-fuzz', tool: 'fuzz', args: { maxExamples: 1000 }, env: 'dev' }).ok, false);
  assert.equal(checkPolicy({ policy: 'security', tool: 'scan', args: { url: 'https://prod.example.com' }, env: 'prod' }).ok, false);
  assert.equal(checkPolicy({ policy: 'security', tool: 'scan', args: { tags: 'dos,exploit' }, env: 'dev' }).ok, false);
  assert.equal(checkPolicy({ policy: 'security', tool: 'scan', args: { url: 'https://dev.example.com', tags: 'headers,misconfig' }, env: 'dev', allowedOrigins: ['https://dev.example.com'] }).ok, true);
});

// 16. Distilled pure-JS superpowers (shrinker, api-fuzzer, chaos-plan, loop-detector)
test('distilled skills: shrinker, api-fuzzer, chaos-plan, and loop-detector work cleanly', () => {
  const sh = generateShrinkCandidates({ kind: 'string', failingValue: 'Hello🚀World'.repeat(5) });
  assert.equal(sh.ok, true);
  assert.ok(sh.candidates.some((c) => c === '🚀'));

  const sn = generateShrinkCandidates({ kind: 'number', failingValue: 1000, passingValue: 10 });
  assert.equal(sn.ok, true);
  assert.ok(sn.candidates.includes(505));

  assert.equal(generateApiFuzzPlan({ method: 'GET', path: '/api/orders', env: 'prod' }).ok, false);
  const fuzz = generateApiFuzzPlan({ method: 'GET', path: '/api/orders', params: ['q'], env: 'staging' });
  assert.equal(fuzz.ok, true);
  assert.ok(fuzz.cases.length >= 10);

  assert.equal(generateChaosPlan({ env: 'prod' }).ok, false);
  const chaos = generateChaosPlan({ env: 'dev', dangerWords: ['pay', 'delete'] });
  assert.equal(chaos.ok, true);
  assert.ok(chaos.safetyRule.includes('pay'));

  const loop = createLoopDetector({ threshold: 2 });
  assert.equal(loop.record('playwright:click:e1', false), '');
  assert.ok(loop.record('playwright:click:e1', false).includes('loop detector'));
  assert.equal(loop.record('playwright:click:e1', true), '');
  assert.equal(loop.record('playwright:click:e1', false), '');
});

// 17. Bug Hunter modes (low/high/max/auto), Progressive Stability Gate & prod safety
test('modes budget properly, auto protects brittle apps, and stability gate holds/escalates', () => {
  assert.ok(HUNT_MODES.low.maxSteps < HUNT_MODES.high.maxSteps && HUNT_MODES.high.maxSteps < HUNT_MODES.max.maxSteps);
  assert.equal(HUNT_MODES.low.includeAxe, false);
  assert.equal(HUNT_MODES.high.includeAxe, true);
  assert.equal(HUNT_MODES.max.includeApiFuzz, true);

  assert.equal(resolveHuntMode('auto', { existingCases: [], recentRuns: [], openBugs: [] }).mode.id, 'low');
  assert.equal(resolveHuntMode('auto', { openBugs: [{ severity: 'critical' }], recentRuns: [{ status: 'passed' }] }).mode.id, 'low');
  assert.equal(resolveHuntMode('auto', { recentRuns: [{ status: 'passed', failed: 0 }] }).mode.id, 'high');

  const lowCharter = buildHuntCharter({ layer: 'web', env: 'dev', mode: 'low' });
  assert.equal(lowCharter.probes.length, 3);
  const holdLow = computeRigorScore({ huntCharter: lowCharter, checks: [{ status: 'fail' }], bugs: [{ severity: 'critical' }] });
  assert.equal(holdLow.stabilityGate.verdict, 'HOLD_AT_LOW');

  const goHigh = computeRigorScore({ huntCharter: lowCharter, checks: [{ status: 'pass' }, { status: 'pass' }, { status: 'pass' }, { status: 'pass' }], bugs: [] });
  assert.equal(goHigh.stabilityGate.verdict, 'READY_FOR_HIGH');

  const maxCharter = buildHuntCharter({ layer: 'web', env: 'prod', mode: 'max' });
  assert.equal(maxCharter.targetDepth, 'safe-read-only-max');
  const bail = computeRigorScore({ huntCharter: maxCharter, checks: [], bugs: [{ severity: 'blocker' }, { severity: 'critical' }] });
  assert.equal(bail.stabilityGate.verdict, 'BAILOUT_UNSTABLE');
});

// 18. Token-saving snapshot compressor collapses repeated rows while preserving errors/alerts
test('compressSnapshot collapses repetitive rows and keeps alerts/inputs intact', () => {
  const rows = Array.from({ length: 40 }, (_, i) => `- listitem "Item ${i}" [ref=e${i + 1}]`);
  const raw = ['- heading "Catalog" [ref=e0]', ...rows, '- alert "Price mismatch" [ref=e99]'].join('\n');
  const out = compressSnapshot(raw, 5000);
  assert.ok(out.length < raw.length / 2, 'should shrink repetitive list significantly');
  assert.ok(out.includes('collapsed by SuperQA'));
  assert.ok(out.includes('Price mismatch'));
  assert.ok(out.includes('Catalog'));
});

// 19. v0.5 fixes: hideSecretsInGoal stopwords & non-web validateInput
test('hideSecretsInGoal ignores English words & validateInput allows non-web drivers', () => {
  const clean = hideSecretsInGoal('Self-test: wrong password shows an error');
  assert.equal(clean.goal, 'Self-test: wrong password shows an error');
  assert.deepEqual(clean.secrets, {});

  const hidden = hideSecretsInGoal('Login with password: RealPass!99 and mpin 4321');
  assert.ok(hidden.goal.includes('{{secret:PASSWORD}}'));
  assert.ok(hidden.goal.includes('{{secret:MPIN}}'));
  assert.ok(!hidden.goal.includes('RealPass!99'));
  assert.ok(!hidden.goal.includes('4321'));

  const dbIn = validateInput({ goal: 'Check orphan orders', url: 'staging_ro', driver: 'dbhub', mode: 'low' });
  assert.equal(dbIn.mode, 'low');
  assert.equal(dbIn.driverProfile, 'dbhub');

  const appIn = validateInput({ goal: 'Test login screen', url: 'com.example.app', driver: 'appium' });
  assert.equal(appIn.driverProfile, 'appium');

  assert.throws(() => validateInput({ goal: 'Test web', url: 'not-a-url', driver: 'playwright' }));
});

// 20. v0.6 ultra-lean batch: maxLooks caps, safe GET API fuzzing & masked bug exports
test('maxLooks caps, api_fuzz_run guards, and exportBugs redaction work cleanly', () => {
  assert.equal(HUNT_MODES.low.maxLooks, 0);
  assert.equal(HUNT_MODES.high.maxLooks, 3);
  assert.equal(HUNT_MODES.max.maxLooks, 6);

  const slug = 'verify-export-tmp';
  const file = path.join(APP_ROOT, 'testcases', `${slug}.json`);
  try {
    saveLibrary(normalizeLibrary({ app: 'https://export.local', slug }));
    recordBug(slug, {
      title: 'Auth header leak',
      severity: 'critical',
      layer: 'api',
      module: 'auth',
      expected: 'Redacted',
      actual: 'Returned Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig',
      stepsToRepro: ['GET /api/me'],
    });
    const md = exportBugs(slug, { format: 'markdown' });
    assert.equal(md.count, 1);
    assert.ok(!md.text.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.ok(md.text.includes('[REDACTED]'));
    const gh = exportBugs(slug, { format: 'github' });
    assert.ok(gh.text.includes('### Steps to Reproduce'));
    const csv = exportBugs(slug, { format: 'jira_csv' });
    assert.ok(csv.text.startsWith('Summary,Description,Priority,Labels,Status,Layer,Module'));
    assert.ok(csv.text.includes('Highest'));
  } finally {
    if (fs.existsSync(file)) fs.rmSync(file);
  }
});

console.log(`\n${passed} passed.\n`);
