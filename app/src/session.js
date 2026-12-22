// One test session: pluggable MCP driver(s), safety guard, run record, bugs & evidence.
// It does NOT decide what to do next — that is the "brain":
//   - mcp-server.js (MCP-first: Antigravity, Claude Code, Grok Build, Cursor...)
//   - vibe-agent.js (API-key / CLI mode)
// Both go through the exact same guarded exec() below.
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, secretValues } from './config.js';
import { startDriverMcp, resolveProfileDrivers } from './drivers/registry.js';
import { createGuard, hideSecretsInGoal, secretNamesIn } from './guard.js';
import { cleanLogins, rememberLogins, savedLogins } from './logins.js';
import { newRunId, listRuns, runDir, saveRun, writeReport } from './runs.js';
import {
  buildHuntContext,
  slugModule,
  validateSuggestedCase,
  VALID_LAYERS,
  VALID_SEVERITIES,
  VALID_SUITES,
} from './library.js';
import { buildHuntCharter, computeRigorScore, formatCharterText, resolveHuntMode } from './bug-hunter.js';
import { compressSnapshot, mergeFindings, scanConsoleText, scanNetworkText, scanSnapshotText } from './passive-scanner.js';
import { runA11yAudit } from './a11y-audit.js';
import { runSecHeaderScan } from './skills/sec-headers.js';
import { createLoopDetector } from './skills/locator-cache.js';

export const EXPOSED = new Set([
  'browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_click', 'browser_type',
  'browser_fill_form', 'browser_select_option', 'browser_press_key', 'browser_hover', 'browser_wait_for',
  'browser_handle_dialog', 'browser_console_messages', 'browser_network_requests', 'browser_tabs',
  'browser_resize', 'browser_find',
]);
const FRAME_AFTER = new Set([
  'browser_navigate', 'browser_navigate_back', 'browser_click', 'browser_type', 'browser_fill_form',
  'browser_select_option', 'browser_press_key', 'browser_handle_dialog', 'browser_tabs', 'browser_resize',
]);
const MAX_RESULT_CHARS = 40000;
const KEY_PAUSE_MS = 350;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const OWN_TOOLS = {
  record_check: {
    description: 'Record one verification you made, with what you expected and what you actually saw. SuperQA attaches a screenshot/evidence when supported by the active driver.',
    parameters: obj({
      title: { type: 'string', description: 'Short, specific name, e.g. "Wrong password shows an error"' },
      expected: { type: 'string' },
      actual: { type: 'string', description: 'What actually happened (quote UI text, metric, status, or masked DB output)' },
      status: { type: 'string', enum: ['pass', 'fail', 'blocked'] },
    }, ['title', 'expected', 'actual', 'status']),
  },
  report_bug: {
    description: 'Log any defect (blocker->cosmetic, copy, perf SLA, DB, API). Kept separate from regression cases.',
    parameters: obj({
      title: { type: 'string' },
      severity: { type: 'string', enum: VALID_SEVERITIES },
      category: { type: 'string' },
      module: { type: 'string' },
      layer: { type: 'string', enum: VALID_LAYERS },
      expected: { type: 'string' },
      actual: { type: 'string' },
      evidenceLevel: { type: 'string', enum: ['confirmed', 'suspected'] },
      blastRadius: { type: 'string', enum: ['user-facing', 'edge-case', 'internal'] },
      stepsToRepro: { type: 'array', items: { type: 'string' } },
      metrics: { type: 'object' },
    }, ['title', 'severity', 'expected', 'actual']),
  },
  deep_scan: {
    description: 'Zero-token scan: console, network (4xx/5xx/N+1), DOM/page-source leaks, axe-core, security headers. Pass includeRaw=true for raw console/network logs.',
    parameters: obj({
      includeRaw: { type: 'boolean' },
    }, []),
  },
  mark_probe: {
    description: 'Mark a Hunt Charter probe (tested|bug_found|skipped|na) to update Rigor Score.',
    parameters: obj({
      probeId: { type: 'string' },
      status: { type: 'string', enum: ['tested', 'bug_found', 'skipped', 'na'] },
      note: { type: 'string' },
    }, ['probeId', 'status']),
  },
  suggest_test_case: {
    description: 'Suggest reusable smoke/regression/edge case (no element refs, no cosmetic tweaks).',
    parameters: obj({
      title: { type: 'string' },
      module: { type: 'string' },
      layer: { type: 'string', enum: VALID_LAYERS },
      suite: { type: 'string', enum: VALID_SUITES },
      priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
      type: { type: 'string', enum: ['smoke', 'sanity', 'functional', 'negative', 'edge', 'ui', 'performance', 'data', 'api'] },
      steps: { type: 'array', items: { type: 'string' } },
      expected: { type: 'string' },
    }, ['title', 'steps', 'expected']),
  },
  ask_human: {
    description: 'Ask the person one short question when you are blocked (OTP, captcha, unclear goal).',
    parameters: obj({ question: { type: 'string' } }, ['question']),
  },
  finish: {
    description: 'End the test with your overall verdict and a plain-English summary for a non-QA reader.',
    parameters: obj({
      verdict: { type: 'string', enum: ['pass', 'fail', 'partial', 'blocked'] },
      summary: { type: 'string' },
    }, ['verdict', 'summary']),
  },
};

export function validateInput(input) {
  const goal = String(input.goal || '').trim();
  if (goal.length < 5) throw new Error('Describe what to test (at least a few words).');
  if (goal.length > 4000) throw new Error('Keep the test description under 4000 characters.');
  const driverProfile = String(input.driver || input.profile || 'playwright').trim().toLowerCase();
  const nonWebOnly = ['db', 'dbhub', 'db_readonly', 'db-nosql', 'appium', 'mobile', 'mobilewright', 'maestro', 'mobile-maestro'].includes(driverProfile);
  const rawUrl = String(input.url || '').trim();
  let urlHref = rawUrl;
  if (!nonWebOnly || /^https?:\/\//i.test(rawUrl)) {
    let url;
    try { url = new URL(rawUrl); } catch { throw new Error('Enter a full website/target address starting with http:// or https:// (or set driver to db/appium/mobilewright/maestro for non-web targets).'); }
    if (!/^https?:$/.test(url.protocol)) throw new Error('Only http:// and https:// addresses can be tested.');
    urlHref = url.href;
  } else if (!rawUrl) {
    urlHref = input.appName || driverProfile;
  }
  const env = ['dev', 'staging', 'prod'].includes(input.env) ? input.env : 'dev';
  const device = input.device === 'mobile' ? 'mobile' : 'desktop';
  const mode = ['auto', 'low', 'high', 'max'].includes(String(input.mode || 'auto').toLowerCase())
    ? String(input.mode || 'auto').toLowerCase()
    : 'auto';
  return {
    goal,
    url: urlHref,
    env,
    device,
    headed: input.headed !== false,
    appName: input.appName || '',
    allowDanger: !!input.allowDanger,
    driverProfile,
    mode,
    module: input.module ? slugModule(input.module) : '',
    brd: String(input.brd || '').trim().slice(0, 6000),
  };
}

export function createSession(cfg, rawInput, hooks = {}) {
  const input = validateInput(rawInput);
  if (input.env === 'prod' && !cfg.allowProdVibe) {
    throw new Error('Vibe testing is off for Production. Use Dev or Staging. (An admin can allow read-only Production runs with "allowProdVibe": true in superqa.config.json.)');
  }
  const onUpdate = hooks.onUpdate || (() => {});
  const app = cfg.apps.find((a) => a.url && sameApp(a.url, input.url));
  const allowedOrigins = (() => {
    try { return [new URL(input.url).origin, ...((app && app.extraOrigins) || [])]; }
    catch { return (app && app.extraOrigins) || []; }
  })();
  const allowedApps = (app && app.allowedApps) || [];
  const driverIds = resolveProfileDrivers(cfg, input.driverProfile);

  const fromGoal = hideSecretsInGoal(input.goal);
  input.goal = fromGoal.goal;
  const typed = cleanLogins(rawInput.logins);
  const secrets = {
    ...secretValues([...cfg.secrets, ...((app && app.secrets) || [])]),
    ...savedLogins(input.url),
    ...fromGoal.secrets,
    ...typed,
  };
  const named = secretNamesIn(input.goal);
  Object.assign(secrets, secretValues(named.filter((n) => secrets[n] === undefined)));
  const missing = [...new Set(named.filter((n) => secrets[n] === undefined))];
  if (missing.length) {
    throw new Error(`The goal uses ${missing.map((n) => `{{secret:${n}}}`).join(', ')}, but SuperQA has no value for it. Add it with npm run login or under Logins.`);
  }
  const maskOnly = secretValues([...new Set(cfg.apps.flatMap((a) => a.secrets || []))]);
  const guard = createGuard({
    dangerWords: cfg.dangerWords,
    env: input.env,
    allowedOrigins,
    allowedApps,
    secrets,
    maskOnly,
    perfLimits: cfg.perf,
    dbLimits: cfg.db,
    appRoot: APP_ROOT,
  });
  const forThisRun = { ...fromGoal.secrets, ...typed };
  if (rawInput.remember) rememberLogins(input.url, forThisRun);

  const primaryDriverId = driverIds[0] || 'playwright';
  const primaryLayer = layerForDriver(primaryDriverId);
  const preContext = buildHuntContext(input.appName || input.url, { module: input.module, layer: primaryLayer, cfg });
  const recentForApp = listRuns(20).filter((r) => {
    try { return new URL(r.url).origin === new URL(input.url).origin; } catch { return false; }
  });
  const modeResolution = resolveHuntMode(input.mode, {
    openBugs: preContext.openBugs,
    existingCases: preContext.relevantCases,
    recentRuns: recentForApp,
  });
  const huntMode = modeResolution.mode;
  const effectiveLimits = {
    ...cfg.limits,
    maxSteps: Math.min(cfg.limits.maxSteps, huntMode.maxSteps),
    maxMinutes: Math.min(cfg.limits.maxMinutes, huntMode.maxMinutes),
  };
  const huntCharter = buildHuntCharter({
    layer: primaryLayer,
    env: input.env,
    mode: huntMode.id,
    module: input.module,
    brd: input.brd,
    existingCases: preContext.relevantCases,
    openBugs: preContext.openBugs,
  });

  const run = {
    id: newRunId(),
    goal: input.goal,
    url: input.url,
    appName: input.appName || app?.name || '',
    env: input.env,
    device: input.device,
    headed: input.headed,
    layer: primaryLayer,
    driver: primaryDriverId,
    drivers: driverIds,
    mode: huntMode.id,
    modeReason: modeResolution.reason,
    module: input.module,
    brdPresent: !!input.brd,
    ai: { provider: cfg.ai.provider, label: cfg.ai.label, model: cfg.ai.model || 'auto', ...(hooks.ai || {}) },
    status: 'starting',
    startedAt: new Date().toISOString(),
    endedAt: null,
    steps: [],
    checks: [],
    bugs: [],
    cases: [],
    passiveFindings: [],
    huntCharter,
    deepScanned: false,
    rigor: null,
    summary: '',
    aiVerdict: '',
    frame: null,
    pending: null,
    pageUrl: '',
    usage: { prompt: 0, completion: 0, calls: 0 },
    limits: effectiveLimits,
    error: null,
    note: '',
    owner: process.pid,
  };
  const dir = runDir(run.id);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });

  const clients = new Map(); // driverId -> started driver client
  const toolToDriver = new Map(); // external toolName -> { driver, client }
  const loopDetector = createLoopDetector({ threshold: 2 });
  const scannedUrls = new Set(); // cache axe-core + sec-headers once per unique path per run
  let looksUsed = 0;
  let primaryMcp = null;
  let closed = false;

  const touch = () => {
    try { saveRun(run); } catch (e) { console.error(`SuperQA: could not save run ${run.id}: ${e.message}`); }
    onUpdate(run);
  };
  const addStep = (step) => { const s = { n: run.steps.length + 1, at: new Date().toISOString(), ...step }; run.steps.push(s); touch(); return s; };
  touch();

  const loginNames = Object.keys(secrets);
  if (loginNames.length) {
    addStep({ kind: 'note', label: `Logins hidden from the AI: ${loginNames.join(', ')}${fromGoal.labels.length ? ` (${fromGoal.labels.join(' and ')} taken out of your goal)` : ''}.` });
  }

  async function takeShot(file) {
    const shotEntry = [...clients.values()].find((c) => c.driver?.screenshotTool);
    if (!shotEntry) return null;
    try {
      const toolName = shotEntry.driver.screenshotTool;
      const args = toolName === 'browser_take_screenshot' ? { type: 'jpeg', scale: 'css' } : {};
      const r = await shotEntry.call(toolName, args);
      if (!r.images[0]) return null;
      fs.writeFileSync(path.join(dir, 'shots', file), Buffer.from(r.images[0].data, 'base64'));
      return file;
    } catch { return null; }
  }

  // On-demand capped screenshot-to-AI (vision check for Playwright / Appium without burning tokens every click).
  async function captureLook() {
    const maxLooks = Number(huntMode.maxLooks ?? 0);
    if (maxLooks <= 0) {
      return { ok: false, error: `Vision look is off in ${huntMode.id.toUpperCase()} mode to save tokens. Use mode="high" (max 3) or mode="max" (max 6).` };
    }
    if (looksUsed >= maxLooks) {
      return { ok: false, error: `Vision look cap reached (${looksUsed}/${maxLooks} in ${huntMode.id.toUpperCase()} mode).` };
    }
    const shotEntry = [...clients.values()].find((c) => c.driver?.screenshotTool);
    if (!shotEntry) return { ok: false, error: 'No active driver supports screenshots.' };
    const isAuthScreen = /login|signin|sign-in|mpin|otp|password|tpin/i.test(run.pageUrl || run.url);
    const toolName = shotEntry.driver.screenshotTool;
    const args = toolName === 'browser_take_screenshot' ? { type: 'jpeg', scale: 'css' } : {};
    const r = await shotEntry.call(toolName, args);
    const img = r.images?.[0];
    if (!img) return { ok: false, error: 'Screenshot returned empty.' };
    looksUsed++;
    const file = `look-${String(looksUsed).padStart(2, '0')}.jpeg`;
    fs.writeFileSync(path.join(dir, 'shots', file), Buffer.from(img.data, 'base64'));
    addStep({ kind: 'look', label: `Vision look (${looksUsed}/${maxLooks}) on ${run.pageUrl || run.url}`, shot: file });
    return {
      ok: true,
      file,
      used: looksUsed,
      max: maxLooks,
      data: img.data,
      mimeType: img.mimeType || 'image/jpeg',
      warning: isAuthScreen ? 'Note: looks like a login/PIN screen — do not transcribe or leak any visible input digits.' : '',
    };
  }

  async function exec(name, args = {}) {
    if (closed) return 'Error: this test has already ended.';

    // ---- SuperQA's own tools ----
    if (name === 'record_check') {
      const status = ['pass', 'fail', 'blocked'].includes(args.status) ? args.status : 'blocked';
      const n = run.checks.length + 1;
      const shot = await takeShot(`check-${String(n).padStart(2, '0')}.jpeg`);
      const check = { n, title: str(args.title, 160), expected: str(args.expected, 400), actual: str(guard.mask(args.actual), 400), status, shot, pageUrl: run.pageUrl };
      run.checks.push(check);
      addStep({ kind: 'check', label: `Check: ${check.title} (${status.toUpperCase()})`, status, shot });
      return `Recorded check ${n} (${status}).${shot ? ' Screenshot saved as evidence.' : ''}`;
    }

    if (name === 'report_bug') {
      const n = run.bugs.length + 1;
      const shot = await takeShot(`bug-${String(n).padStart(2, '0')}.jpeg`);
      const bug = {
        id: `b${n}`,
        module: slugModule(args.module || run.module || 'general'),
        layer: VALID_LAYERS.includes(args.layer) ? args.layer : run.layer,
        sourceDriver: run.driver,
        title: str(guard.mask(args.title), 180),
        severity: VALID_SEVERITIES.includes(args.severity) ? args.severity : 'minor',
        category: str(args.category || 'functional', 30),
        expected: str(guard.mask(args.expected), 500),
        actual: str(guard.mask(args.actual), 500),
        evidenceLevel: args.evidenceLevel === 'suspected' ? 'suspected' : 'confirmed',
        blastRadius: ['user-facing', 'edge-case', 'internal'].includes(args.blastRadius) ? args.blastRadius : 'user-facing',
        stepsToRepro: (Array.isArray(args.stepsToRepro) ? args.stepsToRepro : []).map((s) => str(guard.mask(s), 300)).slice(0, 20),
        pageUrl: run.pageUrl || run.url,
        shot,
        evidence: { shot, metrics: args.metrics && typeof args.metrics === 'object' ? args.metrics : null },
        foundAt: new Date().toISOString(),
      };
      run.bugs.push(bug);
      addStep({ kind: 'bug', label: `Bug [${bug.severity.toUpperCase()}]: ${bug.title}`, shot });
      return `Logged bug ${bug.id} (${bug.severity}, ${bug.evidenceLevel}, module "${bug.module}"). Kept separate from regression test cases.${shot ? ' Screenshot attached.' : ''}`;
    }

    if (name === 'deep_scan') {
      const collected = [];
      const rawOut = [];
      let didConsole = false, didNetwork = false, didSnap = false;
      const pw = clients.get('playwright');
      const sel = clients.get('selenium');
      const appium = clients.get('appium');
      const scanUrl = run.pageUrl || run.url;
      let urlKey = scanUrl;
      try { const u = new URL(scanUrl); urlKey = `${u.origin}${u.pathname}`; } catch { /* raw */ }
      const firstVisit = !scannedUrls.has(urlKey);
      if (firstVisit) scannedUrls.add(urlKey);

      if (pw) {
        try {
          const con = await pw.call('browser_console_messages', {});
          const txt = guard.mask(con.text);
          collected.push(...scanConsoleText(txt, scanUrl));
          if (args.includeRaw) rawOut.push(`### Console\n${compressSnapshot(txt, 4000)}`);
          didConsole = true;
        } catch { /* unsupported */ }
        try {
          const net = await pw.call('browser_network_requests', {});
          const txt = guard.mask(net.text);
          collected.push(...scanNetworkText(txt, scanUrl));
          if (args.includeRaw) rawOut.push(`### Network\n${compressSnapshot(txt, 4000)}`);
          didNetwork = true;
        } catch { /* unsupported */ }
        try {
          const snap = await pw.call('browser_snapshot', {});
          collected.push(...scanSnapshotText(guard.mask(snap.text), scanUrl));
          didSnap = true;
        } catch { /* unsupported */ }
      }
      // Driver-agnostic passive scan for Selenium & Appium
      if (sel) {
        try {
          const tName = sel.tools.find((t) => /snapshot|page_source/i.test(t.name))?.name;
          if (tName) {
            const snap = await sel.call(tName, {});
            collected.push(...scanSnapshotText(guard.mask(snap.text), scanUrl));
            didSnap = true;
          }
        } catch { /* optional */ }
      }
      if (appium) {
        try {
          const src = await appium.call('appium_get_page_source', {});
          collected.push(...scanSnapshotText(guard.mask(src.text), scanUrl));
          didSnap = true;
        } catch { /* optional */ }
      }
      if (/^https?:\/\//i.test(scanUrl)) {
        if (firstVisit && huntMode.includeAxe && (pw || sel)) {
          try {
            const axe = await runA11yAudit({ url: scanUrl, allowedOrigins, storageStateSlug: run.appName || run.url });
            if (axe.ok && axe.violations?.length) {
              for (const v of axe.violations.slice(0, 10)) {
                collected.push({
                  code: `axe_${v.id}`,
                  severity: v.impact === 'critical' ? 'major' : v.impact === 'serious' ? 'minor' : 'cosmetic',
                  category: 'a11y',
                  title: `WCAG [${v.impact}] ${v.id}: ${v.help}`,
                  detail: `${v.nodeCount} node(s): ${v.samples.join(', ')}`,
                  pageUrl: scanUrl,
                });
              }
            }
          } catch { /* optional axe pass */ }
        }
        if (firstVisit && huntMode.includeSecHeaders) {
          try {
            const sec = await runSecHeaderScan({ url: scanUrl, allowedOrigins, env: input.env });
            if (sec.ok && sec.findings?.length) {
              for (const f of sec.findings) {
                if (huntMode.id === 'low' && f.severity === 'cosmetic') continue;
                collected.push({ code: f.id, severity: f.severity, category: f.category, title: f.title, detail: f.detail, pageUrl: scanUrl });
              }
            }
          } catch { /* optional header scan */ }
        }
      }
      run.deepScanned = true;
      const merged = mergeFindings(run.passiveFindings, collected);
      run.passiveFindings = merged.all;
      const rtProbe = run.huntCharter?.probes?.find((p) => p.id === 'silent_runtime');
      if (rtProbe && rtProbe.status === 'pending') {
        rtProbe.status = 'tested';
        rtProbe.note = collected.length ? `Passive scan flagged ${collected.length} signal(s)` : 'Clean runtime scan';
      }
      addStep({ kind: 'scan', label: `Deep passive scan (${[didConsole && 'console', didNetwork && 'network', didSnap && 'DOM/source'].filter(Boolean).join(', ') || 'headers'}): ${collected.length} signal(s)` });
      const body = !collected.length
        ? 'Deep scan complete: no console errors, failed/N+1 requests, sensitive query params, or leaked UI tokens detected.'
        : [
            `Deep scan detected ${collected.length} signal(s) — verify & log real defects with report_bug:`,
            ...collected.map((f) => `- [${f.severity.toUpperCase()}/${f.category}] ${f.title}: ${f.detail}`),
          ].join('\n');
      return rawOut.length ? `${body}\n\n${rawOut.join('\n\n')}` : body;
    }

    if (name === 'mark_probe') {
      const probe = run.huntCharter?.probes?.find((p) => p.id === args.probeId);
      if (!probe) {
        const ids = (run.huntCharter?.probes || []).map((p) => p.id).join(', ');
        return `Error: unknown probeId "${args.probeId}". Valid ids: ${ids}`;
      }
      probe.status = ['tested', 'bug_found', 'skipped', 'na'].includes(args.status) ? args.status : 'tested';
      probe.note = str(guard.mask(args.note || ''), 240);
      addStep({ kind: 'note', label: `Probe [${probe.id}] -> ${probe.status}${probe.note ? `: ${probe.note}` : ''}` });
      const rig = computeRigorScore(run);
      return `Updated probe "${probe.id}" -> ${probe.status}. Current rigor: ${rig.score}/100 (${rig.grade}, ${rig.testedProbes}/${rig.totalProbes} probes).`;
    }

    if (name === 'suggest_test_case') {
      const gate = validateSuggestedCase({ ...args, module: args.module || run.module || 'general' });
      if (!gate.ok) {
        addStep({ kind: 'guard', label: `Rejected regression suggestion: ${str(args.title, 80)}`, ok: false, error: gate.reason });
        return `SuperQA hygiene gate rejected this test case: ${gate.reason}`;
      }
      const tc = {
        id: `c${run.cases.length + 1}`,
        module: gate.module,
        layer: VALID_LAYERS.includes(args.layer) ? args.layer : run.layer,
        driver: run.driver,
        suite: gate.suite,
        title: str(args.title, 160),
        priority: ['P0', 'P1', 'P2', 'P3'].includes(args.priority) ? args.priority : 'P2',
        type: str(args.type || gate.suite, 20),
        steps: gate.steps.map((s) => str(s, 300)).slice(0, 20),
        expected: str(args.expected, 400),
        decision: null,
      };
      run.cases.push(tc);
      addStep({ kind: 'note', label: `Suggested [${tc.suite}] case: ${tc.title}` });
      return `Saved suggestion ${tc.id} (${tc.suite}, module "${tc.module}").${gate.warning ? ` Note: ${gate.warning}` : ''}`;
    }

    if (name === 'ask_human') {
      const q = str(args.question, 400);
      addStep({ kind: 'ask', label: `Asked you: ${q}` });
      if (!hooks.askPerson) return 'No person is watching this run. Decide yourself, or mark the affected check as blocked.';
      const answer = await hooks.askPerson({ type: 'ask', question: q });
      if (answer === 'stop') return 'Run stopped.';
      return `The person answered: ${guard.mask(str(answer, 1000))}`;
    }

    if (name === 'finish') {
      run.aiVerdict = ['pass', 'fail', 'partial', 'blocked'].includes(args.verdict) ? args.verdict : '';
      run.summary = str(guard.mask(args.summary), 1500);
      addStep({ kind: 'note', label: 'AI finished the test' });
      return 'Finished.';
    }

    // ---- External MCP Driver tools (guarded by driver policy) ----
    const entry = toolToDriver.get(name);
    if (!entry) return `Error: tool "${name}" is not available in this session (drivers: ${driverIds.join(', ')}).`;
    const { driver, client } = entry;
    const isPlaywright = driver.id === 'playwright';
    if (isPlaywright && !EXPOSED.has(name)) return `Error: tool "${name}" is not available in vibe testing.`;

    const label = isPlaywright ? describeAction(name, args, guard) : `${driver.id}: ${name}`;
    const unknown = guard.unknownSecrets(args);
    if (unknown.length) {
      const list = unknown.map((n) => `{{secret:${n}}}`).join(', ');
      addStep({ kind: 'guard', label: `Stopped: ${label}`, ok: false, error: `${list} is not a login for this test, so nothing was typed.` });
      return `SuperQA blocked this action: ${list} is not a login for this test. Logins you may type: ${loginList()}.`;
    }

    const verdict = guard.checkForDriver(driver, name, args);
    if (!verdict.ok && verdict.kind === 'blocked') {
      addStep({ kind: 'guard', label: `Stopped: ${label}`, ok: false, error: verdict.reason });
      return `SuperQA blocked this action: ${verdict.reason} Mark related checks as blocked and continue.`;
    }
    if (!verdict.ok && verdict.kind === 'danger') {
      const intent = isPlaywright ? intentOf(name, args, guard) : `${name} (${verdict.label || ''})`;
      let allowed = false;
      if (hooks.askPerson) {
        const answer = await hooks.askPerson({ type: 'approve', question: `The AI wants to ${intent}. ${verdict.reason} Allow it?`, detail: verdict.label });
        allowed = answer === 'allow';
      } else {
        allowed = input.allowDanger;
      }
      if (!allowed) {
        addStep({ kind: 'guard', label: `Safety stop: did not ${intent}`, ok: false, error: verdict.reason });
        return `SuperQA blocked this action: ${verdict.reason} A person must approve it and did not.`;
      }
      addStep({ kind: 'guard', label: `You allowed: ${label}` });
    }

    const keyByKey = isPlaywright && name === 'browser_type' && ((args.slowly && secretNamesIn(args.text).length > 0) || guard.typesWholePin(args.text));
    const pinFields = isPlaywright && name === 'browser_fill_form' && Array.isArray(args.fields) ? args.fields.filter((f) => guard.typesWholePin(f.value)) : [];
    const res = keyByKey ? await typeKeyByKey(client, args)
      : pinFields.length ? await fillFormWithPins(client, args, pinFields)
      : await client.call(name, guard.fillSecrets(args));

    const text = guard.mask(res.text);
    guard.learn(text);
    const code = keyByKey || pinFields.length ? undefined : text.match(/### Ran Playwright code\n```js\n([\s\S]*?)```/)?.[1]?.trim();
    const pageUrl = text.match(/- Page URL: (\S+)/)?.[1];
    if (pageUrl) run.pageUrl = pageUrl;

    // Automatic zero-AI passive defect scanning on every snapshot/console/network response
    let passiveAlert = '';
    try {
      const auto = name === 'browser_console_messages'
        ? scanConsoleText(text, run.pageUrl || run.url)
        : name === 'browser_network_requests'
          ? scanNetworkText(text, run.pageUrl || run.url)
          : (isPlaywright || /snapshot|page_source/i.test(name) ? scanSnapshotText(text, run.pageUrl || run.url) : []);
      if (auto.length) {
        const merged = mergeFindings(run.passiveFindings, auto);
        run.passiveFindings = merged.all;
        if (merged.added.length) {
          passiveAlert = `\n\n[SuperQA passive scanner spotted ${merged.added.length} new signal(s) — investigate & report_bug if real]:\n${merged.added.map((f) => `- [${f.severity.toUpperCase()}] ${f.title}: ${f.detail}`).join('\n')}`;
        }
      }
    } catch { /* never break a step */ }

    const step = addStep({
      kind: 'action',
      driver: driver.id,
      tool: name,
      label,
      ok: !res.isError,
      code,
      error: res.isError ? str(text.replace(/^### Error\n/, ''), 300) : undefined,
    });

    const frameSet = driver.frameAfter || (isPlaywright ? [...FRAME_AFTER] : []);
    if (frameSet.includes(name)) {
      const shot = await takeShot(`step-${String(step.n).padStart(3, '0')}.jpeg`);
      if (shot) { step.shot = shot; run.frame = { file: shot, url: run.pageUrl, at: step.at }; touch(); }
    }

    const loopNote = loopDetector.record(`${driver.id}:${name}:${args.target || args.url || ''}`, !res.isError);
    let forModel = text.replace(/### Ran Playwright code\n```js\n[\s\S]*?```\n?/g, '');
    if (pageUrl && guard.isOutside(pageUrl)) forModel += `\nNote: the page is now outside the app (${pageUrl}). Go back unless the goal needs this site.`;
    if (passiveAlert) forModel += passiveAlert;
    if (loopNote) forModel += loopNote;
    forModel = compressSnapshot(forModel, huntMode.maxResultChars || MAX_RESULT_CHARS);
    return res.isError ? `Error: ${forModel}` : forModel;
  }

  async function typeKeyByKey(client, args) {
    const keys = [...guard.fillSecrets(String(args.text ?? ''))];
    if (!args.slowly) {
      const cleared = await client.call('browser_type', { ...args, text: '', slowly: false, submit: false });
      if (cleared.isError) return cleared;
    }
    let res = await client.call('browser_type', { ...args, text: keys[0] ?? '', slowly: true, submit: false });
    for (const k of keys.slice(1)) {
      if (res.isError || closed) break;
      await sleep(KEY_PAUSE_MS);
      res = await client.call('browser_press_key', { key: k === ' ' ? 'Space' : k });
    }
    if (!res.isError && args.submit) { await sleep(KEY_PAUSE_MS); res = await client.call('browser_press_key', { key: 'Enter' }); }
    if (res.isError) return res;
    await sleep(KEY_PAUSE_MS);
    const snap = await client.call('browser_snapshot', {});
    return { ...snap, text: `Typed it one key at a time (${keys.length} keys), pausing between keys.\n${snap.text}` };
  }

  async function fillFormWithPins(client, args, pinFields) {
    const rest = args.fields.filter((f) => !pinFields.includes(f));
    let res = rest.length ? await client.call('browser_fill_form', guard.fillSecrets({ ...args, fields: rest })) : null;
    for (const f of pinFields) {
      if (res?.isError || closed) break;
      res = await typeKeyByKey(client, { target: f.target, element: f.name, text: f.value });
    }
    return res;
  }

  function loginList() {
    const pins = guard.pinLengths();
    return loginNames.length ? loginNames.map((n) => `{{secret:${n}}}${pins[n] ? ` (${pins[n]} digits)` : ''}`).join(', ') : 'none';
  }

  function allActiveTools() {
    const out = [];
    for (const [, entry] of clients) {
      const allow = entry.driver.exposedTools ? new Set(entry.driver.exposedTools) : null;
      for (const t of entry.tools || []) {
        if (allow && !allow.has(t.name)) continue;
        if (entry.driver.id === 'playwright' && !EXPOSED.has(t.name)) continue;
        out.push(t);
      }
    }
    return out;
  }

  return {
    run, input, guard, touch, addStep, exec, captureLook,
    loginNames, loginList, allowedOrigins, driverIds,

    async start() {
      for (const id of driverIds) {
        const started = await startDriverMcp(cfg, id, {
          headless: !input.headed,
          browser: cfg.browser || 'chrome',
          device: input.device === 'mobile' ? 'mobile' : '',
          outputDir: path.join(dir, 'mcp', id),
        });
        clients.set(id, started);
        if (!primaryMcp) primaryMcp = started;
        const allow = started.driver.exposedTools ? new Set(started.driver.exposedTools) : null;
        for (const t of started.tools || []) {
          if (allow && !allow.has(t.name)) continue;
          if (!toolToDriver.has(t.name)) toolToDriver.set(t.name, { driver: started.driver, client: started });
        }
      }
      run.status = 'running';
      touch();
    },

    browserTools: allActiveTools,

    rules({ chat = false, toolPrefix = '' } = {}) {
      let rules = huntMode.id === 'low'
        ? [
            '# SuperQA Bug Hunter — LOW Mode (Low Token / Fast Deep Smoke)',
            '- Test the core goal fast, run `deep_scan` once on the main screen, try empty + 1 invalid input, check security hygiene.',
            '- Report every defect with `report_bug` (`confirmed` only when directly observed). Keep `suggest_test_case` strictly for reusable smoke/regression flows (no typos/refs).',
            '- Mark probes with `mark_probe`, end with `finish`.',
          ].join('\n')
        : fs.readFileSync(path.join(APP_ROOT, 'guidelines', 'vibe-testing.md'), 'utf8');
      if (toolPrefix) rules = renameTools(rules, toolPrefix);
      const huntCtx = buildHuntContext(input.appName || input.url, { module: input.module, layer: primaryLayer, cfg });
      const facts = `

## This run
- Mode: **${huntMode.label}** (${modeResolution.reason})
- Target: ${input.url} (${input.env}${input.env === 'prod' ? ' — READ-ONLY' : ''})
- Driver(s): ${driverIds.join(', ')} (layer: ${primaryLayer}) | Module: ${input.module || 'auto'}
- Origins: ${allowedOrigins.join(', ')}
- Logins: ${loginNames.length ? loginList() : 'none'}
- Budget: max ${effectiveLimits.maxSteps} actions, ${effectiveLimits.maxMinutes} min.${input.brd ? `\n\n## BRD\n${input.brd}` : ''}

## QA Memory
${huntCtx.summaryText}

## Hunt Charter
${formatCharterText(run.huntCharter)}`;
      const chatNotes = chat ? `

## Chat Rules
- Use only ${toolPrefix}* tools. Never bypass SuperQA.
- Utility skills live in one compact tool: \`${toolPrefix}toolkit({ action: "payloads"|"shrink"|"sec_scan"|"a11y"|"chaos"|"api_fuzz"|"lint", ... })\`.
- Always finish with \`${toolPrefix}finish\`.` : '';
      return rules + facts + chatNotes;
    },

    fail(e) {
      run.error = guard.mask(e.message || String(e));
      if (primaryMcp?.stderr && /browser|chrome|executable/i.test(primaryMcp.stderr())) {
        run.error += `\nDriver log: ${guard.mask(primaryMcp.stderr().slice(-600))}`;
      }
    },

    async close({ stopped = false, finished = false, note = '' } = {}) {
      if (closed) return run;
      closed = true;
      if (note) run.note = note;
      for (const [, c] of clients) {
        try { await c.close(); } catch { /* ignore */ }
      }
      cleanupMcpFiles(path.join(dir, 'mcp'), guard);
      run.pending = null;
      run.endedAt = new Date().toISOString();
      run.rigor = computeRigorScore(run);
      // Run-over-run trend delta vs previous run on the same origin/app
      try {
        const prev = listRuns(20).find((r) => r.id !== run.id && (r.url === run.url || (run.appName && r.appName === run.appName)));
        if (prev) {
          run.trend = {
            prevRunId: prev.id,
            bugDelta: run.bugs.length - (prev.bugs || 0),
            failDelta: run.checks.filter((c) => c.status === 'fail').length - (prev.failed || 0),
          };
        }
      } catch { /* non-fatal */ }
      run.status = finalStatus(run, { stopped, finished });
      saveRun(run);
      writeReport(run);
      onUpdate(run);
      return run;
    },

    get closed() { return closed; },
  };
}

function layerForDriver(id) {
  if (['appium', 'mobilewright'].includes(id)) return 'mobile';
  if (['jmeter', 'k6'].includes(id)) return 'perf';
  if (['dbhub', 'db_readonly'].includes(id)) return 'db';
  if (id === 'bruno') return 'api';
  return 'web';
}

function finalStatus(run, { stopped, finished }) {
  if (stopped) return 'stopped';
  if (run.error) return 'error';
  const fails = run.checks.filter((c) => c.status === 'fail').length;
  const blocked = run.checks.filter((c) => c.status === 'blocked').length;
  if (fails) return 'failed';
  if (!run.checks.length && !run.bugs.length) return 'incomplete';
  if (blocked || !finished) return 'partial';
  return 'passed';
}

export function renameTools(text, prefix) {
  return text
    .replace(/`browser_([a-z_]+)`/g, (_, n) => `\`${prefix}${n}\``)
    .replace(/`(record_check|report_bug|suggest_test_case|deep_scan|mark_probe|finish)`/g, (_, n) => `\`${prefix}${n}\``)
    .replace(/call `ask_human` once/g, 'ask the person in the chat once');
}

export function describeAction(name, a, guard) {
  const el = a.element || guard.labelFor(a.target) || 'an element';
  const shown = (t) => (/\{\{secret:/.test(t || '') ? '•••• (secret)' : `"${str(t, 40)}"`);
  switch (name) {
    case 'browser_navigate': return `Opened ${a.url}`;
    case 'browser_navigate_back': return 'Went back';
    case 'browser_snapshot': return 'Read the page';
    case 'browser_click': return `${a.doubleClick ? 'Double-clicked' : 'Clicked'} ${el}`;
    case 'browser_type': return `Typed ${shown(a.text)}${a.slowly ? ' key by key' : ''} into ${el}${a.submit ? ' and pressed Enter' : ''}`;
    case 'browser_fill_form': return `Filled ${Array.isArray(a.fields) ? a.fields.length : ''} form fields`;
    case 'browser_select_option': return `Chose ${(a.values || []).join(', ')} in ${el}`;
    case 'browser_press_key': return `Pressed ${a.key}`;
    case 'browser_hover': return `Hovered over ${el}`;
    case 'browser_wait_for': return a.text ? `Waited for "${str(a.text, 40)}"` : a.textGone ? `Waited for "${str(a.textGone, 40)}" to go away` : `Waited ${a.time}s`;
    case 'browser_handle_dialog': return a.accept ? 'Accepted a pop-up' : 'Dismissed a pop-up';
    case 'browser_console_messages': return 'Checked the browser console for errors';
    case 'browser_network_requests': return 'Checked the network calls';
    case 'browser_tabs': return `Tabs: ${a.action || ''}`;
    case 'browser_resize': return `Resized the window to ${a.width}×${a.height}`;
    case 'browser_find': return 'Searched the page';
    default: return name;
  }
}

function intentOf(name, a, guard) {
  const el = a.element || guard.labelFor(a.target) || 'an element';
  switch (name) {
    case 'browser_click': return `click "${el}"`;
    case 'browser_type': return `type into "${el}" and press Enter`;
    case 'browser_select_option': return `choose ${(a.values || []).join(', ')} in "${el}"`;
    case 'browser_fill_form': return 'fill in and submit a form';
    case 'browser_drag': return `drag "${el}"`;
    default: return describeAction(name, a, guard);
  }
}

export function str(v, max) {
  const s = String(v ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function obj(properties, required) {
  return { type: 'object', properties, required, additionalProperties: false };
}

export function goalLogins(cfg, goal, url, have = []) {
  const out = hideSecretsInGoal(String(goal ?? '').slice(0, 2000));
  const app = cfg.apps.find((a) => a.url && sameApp(a.url, url));
  const named = [...new Set(secretNamesIn(out.goal))];
  let saved = {};
  try { saved = /^https?:\/\//i.test(url) ? savedLogins(url) : {}; } catch { /* no saved logins */ }
  const known = new Set([
    ...Object.keys(secretValues([...cfg.secrets, ...((app && app.secrets) || []), ...named])),
    ...Object.keys(saved), ...Object.keys(out.secrets), ...have,
  ]);
  return {
    goal: out.goal,
    logins: Object.entries(out.secrets).map(([name, value]) => ({ name, value })),
    needs: named.filter((n) => !known.has(n)),
  };
}

function sameApp(appUrl, url) {
  try {
    const a = new URL(appUrl), b = new URL(url);
    if (a.origin === b.origin) return true;
    const local = (h) => h === '127.0.0.1' || h === 'localhost';
    return local(a.hostname) && local(b.hostname) && a.pathname !== '/' && b.pathname.startsWith(a.pathname);
  } catch { return false; }
}

function cleanupMcpFiles(mcpDir, guard) {
  let stack = [mcpDir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const p = path.join(cur, ent.name);
      try {
        if (ent.isDirectory()) stack.push(p);
        else if (/\.(png|jpe?g|webp)$/i.test(ent.name)) fs.rmSync(p);
        else {
          const before = fs.readFileSync(p, 'utf8');
          const after = guard.mask(before);
          if (after !== before) fs.writeFileSync(p, after);
        }
      } catch { /* ignore */ }
    }
  }
}
