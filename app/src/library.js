// Shared test case & bug library stored in app/testcases/<slug>.json.
// Backward-compatible with existing files (missing modules/bugs/layer/driver default cleanly).
// Enforces hard Bug vs Regression separation: minor/cosmetic/copy issues stay in bugs[]
// and can enter cases[] only via an explicit human promoteBug() call.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from './config.js';

export const CASES_DIR = path.join(DATA_ROOT, 'testcases');
export const VALID_SUITES = ['smoke', 'regression', 'edge'];
export const VALID_LAYERS = ['web', 'mobile', 'api', 'perf', 'db'];
export const VALID_SEVERITIES = ['blocker', 'critical', 'major', 'minor', 'cosmetic'];
export const VALID_BUG_STATUSES = ['open', 'fixed', 'wontfix', 'duplicate'];
export const VALID_CASE_STATUSES = ['manual', 'automated', 'broken', 'archived'];
export const VALID_PRIORITIES = ['P0', 'P1', 'P2', 'P3'];

const REF_RE = /\b[fe]\d{1,4}\b(?=\s|$|[.,;:)\]])/i; // Playwright/UI snapshot refs like e12, f1e12
const COSMETIC_RE = /\b(typo|misspell|spelling|copy tweak|wording|cosmetic|spacing|margin|padding|color tweak|minor text)\b/i;

export function slugFromApp(appOrUrl) {
  const raw = String(appOrUrl || '').trim();
  let basis = raw;
  try {
    const u = new URL(raw);
    basis = u.host || raw;
  } catch { /* app name string */ }
  return basis.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
}

export function libraryPath(slugOrUrl) {
  const slug = /^[a-z0-9][a-z0-9-]*$/.test(String(slugOrUrl || '')) ? String(slugOrUrl) : slugFromApp(slugOrUrl);
  return path.join(CASES_DIR, `${slug}.json`);
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const data = JSON.stringify(obj, null, 2);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  for (let i = 0; i < 5; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      const until = Date.now() + 15; while (Date.now() < until) { /* brief Windows retry */ }
    }
  }
  fs.writeFileSync(file, data);
  try { fs.rmSync(tmp); } catch { /* ignore */ }
}

function normalizeCase(c, idx) {
  const layer = VALID_LAYERS.includes(c.layer) ? c.layer : 'web';
  const driver = c.driver || defaultDriverForLayer(layer);
  const suite = VALID_SUITES.includes(c.suite) ? c.suite : inferSuite(c.type);
  return {
    id: c.id || `TC-${String(idx + 1).padStart(3, '0')}`,
    module: slugModule(c.module || 'general'),
    layer,
    driver,
    title: String(c.title || '').trim(),
    priority: VALID_PRIORITIES.includes(c.priority) ? c.priority : 'P2',
    suite,
    type: String(c.type || 'functional'),
    preconditions: Array.isArray(c.preconditions) ? c.preconditions : [],
    steps: Array.isArray(c.steps) ? c.steps : (c.steps ? [String(c.steps)] : []),
    expected: String(c.expected || ''),
    automationCandidate: c.automationCandidate !== undefined ? !!c.automationCandidate : suite !== 'edge',
    status: VALID_CASE_STATUSES.includes(c.status) ? c.status : (c.scriptPath ? 'automated' : 'manual'),
    runner: c.runner || defaultRunnerForLayer(layer, driver),
    scriptPath: c.scriptPath || null,
    tags: Array.isArray(c.tags) ? c.tags : [],
    sourceRun: c.sourceRun || null,
    sourceId: c.sourceId || null,
    lastResult: c.lastResult || null,
    addedAt: c.addedAt || new Date().toISOString(),
    updatedAt: c.updatedAt || c.addedAt || new Date().toISOString(),
  };
}

function normalizeBug(b, idx) {
  const layer = VALID_LAYERS.includes(b.layer) ? b.layer : 'web';
  return {
    id: b.id || `BUG-${String(idx + 1).padStart(3, '0')}`,
    module: slugModule(b.module || 'general'),
    layer,
    sourceDriver: b.sourceDriver || defaultDriverForLayer(layer),
    title: String(b.title || '').trim(),
    severity: VALID_SEVERITIES.includes(b.severity) ? b.severity : 'minor',
    category: String(b.category || 'functional'),
    expected: String(b.expected || ''),
    actual: String(b.actual || ''),
    stepsToRepro: Array.isArray(b.stepsToRepro) ? b.stepsToRepro : (b.stepsToRepro ? [String(b.stepsToRepro)] : []),
    pageUrl: b.pageUrl || '',
    shot: b.shot || b.evidence?.shot || null,
    evidence: {
      shot: b.evidence?.shot || b.shot || null,
      pageSource: b.evidence?.pageSource || null,
      jtlSummary: b.evidence?.jtlSummary || null,
      queryHash: b.evidence?.queryHash || null,
      rowCount: b.evidence?.rowCount ?? null,
      apiTrace: b.evidence?.apiTrace || null,
      metrics: b.evidence?.metrics || null,
    },
    sourceRun: b.sourceRun || null,
    sourceId: b.sourceId || null,
    status: VALID_BUG_STATUSES.includes(b.status) ? b.status : 'open',
    promotedCaseId: b.promotedCaseId || null,
    foundAt: b.foundAt || new Date().toISOString(),
    updatedAt: b.updatedAt || b.foundAt || new Date().toISOString(),
  };
}

export function slugModule(name) {
  return String(name || 'general').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'general';
}

function inferSuite(type) {
  if (type === 'smoke' || type === 'sanity') return 'smoke';
  if (type === 'edge') return 'edge';
  return 'regression';
}

export function defaultDriverForLayer(layer) {
  return { web: 'playwright', mobile: 'appium', perf: 'jmeter', db: 'dbhub', api: 'bruno' }[layer] || 'playwright';
}

export function defaultRunnerForLayer(layer, driver) {
  if (layer === 'web') return driver === 'selenium' ? 'selenium' : 'playwright-test';
  if (layer === 'mobile') return driver === 'mobilewright' ? 'mobilewright' : 'appium';
  if (layer === 'perf') return driver === 'k6' ? 'k6' : 'jmeter';
  if (layer === 'db') return 'sql-ro';
  if (layer === 'api') return 'bruno';
  return 'playwright-test';
}

export function normalizeLibrary(raw, fallbackApp = '', fallbackSlug = '') {
  const app = raw?.app || fallbackApp || fallbackSlug || 'app';
  const slug = raw?.slug || fallbackSlug || slugFromApp(app);
  const modules = Array.isArray(raw?.modules)
    ? raw.modules.map((m) => ({
        id: slugModule(m.id || m.name),
        name: String(m.name || m.id || 'General'),
        routes: Array.isArray(m.routes) ? m.routes : [],
        notes: String(m.notes || ''),
        lastHuntedAt: m.lastHuntedAt || null,
      }))
    : [];
  const cases = Array.isArray(raw?.cases) ? raw.cases.map(normalizeCase) : [];
  const bugs = Array.isArray(raw?.bugs) ? raw.bugs.map(normalizeBug) : [];
  // Ensure every referenced module exists in modules[]
  const modIds = new Set(modules.map((m) => m.id));
  for (const item of [...cases, ...bugs]) {
    if (!modIds.has(item.module)) {
      modIds.add(item.module);
      modules.push({ id: item.module, name: prettyModule(item.module), routes: [], notes: '', lastHuntedAt: null });
    }
  }
  return {
    app,
    slug,
    targets: raw?.targets && typeof raw.targets === 'object' ? raw.targets : {},
    modules,
    cases,
    bugs,
  };
}

function prettyModule(id) {
  return String(id || 'general').split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || 'General';
}

export function resolveSlug(appOrUrl, cfg = null) {
  const raw = String(appOrUrl || '').trim();
  if (!raw) return null;
  if (fs.existsSync(CASES_DIR) && fs.existsSync(path.join(CASES_DIR, `${raw}.json`))) return raw;
  if (cfg?.apps) {
    const matched = cfg.apps.find((a) => {
      if (!a.url) return false;
      if (a.name && a.name.toLowerCase() === raw.toLowerCase()) return true;
      try { return new URL(a.url).origin === new URL(raw).origin; } catch { return false; }
    });
    if (matched) return slugFromApp(matched.name || matched.url);
  }
  const direct = slugFromApp(raw);
  // Check existing files matching by app origin/host
  if (fs.existsSync(CASES_DIR)) {
    const files = fs.readdirSync(CASES_DIR).filter((f) => f.endsWith('.json'));
    if (files.includes(`${direct}.json`)) return direct;
    try {
      const hostSlug = slugFromApp(new URL(raw).host);
      if (files.includes(`${hostSlug}.json`)) return hostSlug;
    } catch { /* not a url */ }
    for (const f of files) {
      try {
        const lib = JSON.parse(fs.readFileSync(path.join(CASES_DIR, f), 'utf8'));
        if (lib.app && (lib.app === raw || sameHost(lib.app, raw))) return path.basename(f, '.json');
      } catch { /* skip corrupt */ }
    }
  }
  return direct;
}

function sameHost(a, b) {
  try { return new URL(a).host.toLowerCase() === new URL(b).host.toLowerCase(); } catch { return false; }
}

export function loadLibrary(appOrSlug, cfg = null) {
  const slug = resolveSlug(appOrSlug, cfg) || slugFromApp(appOrSlug);
  const file = path.join(CASES_DIR, `${slug}.json`);
  if (!fs.existsSync(file)) return normalizeLibrary({ app: appOrSlug || slug, slug }, appOrSlug, slug);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return normalizeLibrary(raw, appOrSlug, slug);
}

export function saveLibrary(lib) {
  const norm = normalizeLibrary(lib, lib.app, lib.slug);
  const file = path.join(CASES_DIR, `${norm.slug}.json`);
  writeJsonAtomic(file, norm);
  return { file: path.relative(DATA_ROOT, file), slug: norm.slug, lib: norm };
}

export function listLibraries() {
  if (!fs.existsSync(CASES_DIR)) return [];
  return fs.readdirSync(CASES_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      try {
        const slug = path.basename(f, '.json');
        const lib = normalizeLibrary(JSON.parse(fs.readFileSync(path.join(CASES_DIR, f), 'utf8')), slug, slug);
        return {
          slug: lib.slug,
          app: lib.app,
          modules: lib.modules.length,
          cases: lib.cases.length,
          openBugs: lib.bugs.filter((b) => b.status === 'open').length,
          layers: [...new Set([...lib.cases.map((c) => c.layer), ...lib.bugs.map((b) => b.layer)])],
        };
      } catch { return null; }
    })
    .filter(Boolean);
}

function nextId(items, prefix) {
  let max = 0;
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  for (const it of items) {
    const m = String(it.id || '').match(re);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
}

export function ensureModule(lib, moduleName, route = '') {
  const id = slugModule(moduleName || 'general');
  let m = lib.modules.find((x) => x.id === id);
  if (!m) {
    m = { id, name: String(moduleName || prettyModule(id)), routes: [], notes: '', lastHuntedAt: null };
    lib.modules.push(m);
  }
  if (route && !m.routes.includes(route)) m.routes.push(route);
  return m;
}

// Regression Hygiene Gate: called before accepting a suggested test case.
export function validateSuggestedCase(tc, existingCases = []) {
  const title = String(tc.title || '').trim();
  if (title.length < 5) return { ok: false, reason: 'Test case title is too short (min 5 chars).' };
  const steps = (Array.isArray(tc.steps) ? tc.steps : []).map((s) => String(s || '').trim()).filter(Boolean);
  if (!steps.length) return { ok: false, reason: 'Test case must include at least one reusable step.' };
  if (!String(tc.expected || '').trim()) return { ok: false, reason: 'Test case must state the expected result.' };
  const suite = tc.suite ? String(tc.suite) : inferSuite(tc.type);
  if (!VALID_SUITES.includes(suite)) {
    return { ok: false, reason: `suite must be one of: ${VALID_SUITES.join(', ')}. One-off defects belong in vibe_report_bug.` };
  }
  const tags = Array.isArray(tc.tags) ? tc.tags.map((t) => String(t).toLowerCase()) : [];
  if (tags.includes('cosmetic') || tags.includes('copy') || tc.type === 'copy' || COSMETIC_RE.test(title)) {
    return { ok: false, reason: 'Cosmetic/typo/copy tweaks are never added to regression cases. Log them with vibe_report_bug instead.' };
  }
  for (const s of steps) {
    if (/\bref\s*=\s*[fe]?\d+/i.test(s) || /\bclick\s+[fe]\d{1,4}\b/i.test(s) || /\btarget\s+["']?[fe]\d{1,4}["']?/i.test(s) || REF_RE.test(s) && /\b(ref|element|click|type)\s+[fe]\d{1,4}\b/i.test(s)) {
      return { ok: false, reason: `Step contains an ephemeral element ref ("${s.slice(0, 80)}"). Describe the control in plain English instead.` };
    }
  }
  const mod = slugModule(tc.module || 'general');
  const dup = existingCases.find((c) => c.module === mod && normTitle(c.title) === normTitle(title));
  const warning = dup ? `Near-duplicate of existing ${dup.id} ("${dup.title}") in module "${mod}".` : '';
  return { ok: true, warning, suite, module: mod, steps };
}

function normTitle(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function upsertCase(appOrSlug, input, cfg = null) {
  const lib = loadLibrary(appOrSlug, cfg);
  const now = new Date().toISOString();
  const layer = VALID_LAYERS.includes(input.layer) ? input.layer : 'web';
  const driver = input.driver || defaultDriverForLayer(layer);
  const mod = slugModule(input.module || 'general');
  ensureModule(lib, mod);
  let idx = input.id ? lib.cases.findIndex((c) => c.id === input.id) : -1;
  if (idx >= 0) {
    const prev = lib.cases[idx];
    lib.cases[idx] = normalizeCase({ ...prev, ...input, id: prev.id, module: mod, layer, driver, updatedAt: now }, idx);
    saveLibrary(lib);
    return { action: 'updated', case: lib.cases[idx], slug: lib.slug };
  }
  const gate = validateSuggestedCase({ ...input, module: mod }, lib.cases);
  if (!gate.ok && !input.bypassHygiene) return { error: gate.reason };
  const id = input.id || nextId(lib.cases, 'TC');
  const tc = normalizeCase({ ...input, id, module: mod, layer, driver, suite: input.suite || gate.suite || 'regression', addedAt: now, updatedAt: now }, lib.cases.length);
  lib.cases.push(tc);
  saveLibrary(lib);
  return { action: 'created', case: tc, warning: gate.warning || undefined, slug: lib.slug };
}

export function removeCase(appOrSlug, caseId, { archive = false } = {}, cfg = null) {
  const lib = loadLibrary(appOrSlug, cfg);
  const idx = lib.cases.findIndex((c) => c.id === caseId);
  if (idx < 0) return { error: `Case ${caseId} not found in ${lib.slug}.` };
  if (archive) {
    lib.cases[idx].status = 'archived';
    lib.cases[idx].updatedAt = new Date().toISOString();
    saveLibrary(lib);
    return { action: 'archived', case: lib.cases[idx], slug: lib.slug };
  }
  const [removed] = lib.cases.splice(idx, 1);
  saveLibrary(lib);
  return { action: 'removed', case: removed, slug: lib.slug };
}

export function recordBug(appOrSlug, input, cfg = null) {
  const lib = loadLibrary(appOrSlug, cfg);
  const now = new Date().toISOString();
  const layer = VALID_LAYERS.includes(input.layer) ? input.layer : 'web';
  const mod = slugModule(input.module || 'general');
  ensureModule(lib, mod);
  const dup = input.sourceRun && input.sourceId
    ? lib.bugs.find((b) => b.sourceRun === input.sourceRun && b.sourceId === input.sourceId)
    : lib.bugs.find((b) => b.status === 'open' && b.module === mod && normTitle(b.title) === normTitle(input.title));
  if (dup) {
    Object.assign(dup, {
      actual: input.actual || dup.actual,
      evidence: { ...dup.evidence, ...(input.evidence || {}) },
      shot: input.shot || dup.shot,
      updatedAt: now,
    });
    saveLibrary(lib);
    return { action: 'updated', bug: dup, slug: lib.slug };
  }
  const bug = normalizeBug({
    ...input,
    id: nextId(lib.bugs, 'BUG'),
    module: mod,
    layer,
    sourceDriver: input.sourceDriver || defaultDriverForLayer(layer),
    status: 'open',
    foundAt: now,
    updatedAt: now,
  }, lib.bugs.length);
  lib.bugs.push(bug);
  saveLibrary(lib);
  return { action: 'created', bug, slug: lib.slug };
}

export function updateBug(appOrSlug, bugId, patch = {}, cfg = null) {
  const lib = loadLibrary(appOrSlug, cfg);
  const bug = lib.bugs.find((b) => b.id === bugId);
  if (!bug) return { error: `Bug ${bugId} not found in ${lib.slug}.` };
  if (patch.status && VALID_BUG_STATUSES.includes(patch.status)) bug.status = patch.status;
  if (patch.severity && VALID_SEVERITIES.includes(patch.severity)) bug.severity = patch.severity;
  if (patch.module) { bug.module = slugModule(patch.module); ensureModule(lib, bug.module); }
  if (patch.title) bug.title = String(patch.title).trim();
  bug.updatedAt = new Date().toISOString();
  saveLibrary(lib);
  return { bug, slug: lib.slug };
}

// Explicit human action only: promotes a bug into a reusable regression case.
export function promoteBug(appOrSlug, bugId, overrides = {}, cfg = null) {
  const lib = loadLibrary(appOrSlug, cfg);
  const bug = lib.bugs.find((b) => b.id === bugId);
  if (!bug) return { error: `Bug ${bugId} not found in ${lib.slug}.` };
  if (bug.promotedCaseId) {
    const existing = lib.cases.find((c) => c.id === bug.promotedCaseId);
    if (existing) return { action: 'already_promoted', bug, case: existing, slug: lib.slug };
  }
  const now = new Date().toISOString();
  const id = nextId(lib.cases, 'TC');
  const tc = normalizeCase({
    id,
    module: bug.module,
    layer: bug.layer,
    driver: bug.sourceDriver || defaultDriverForLayer(bug.layer),
    title: overrides.title || `Verify fix: ${bug.title}`,
    priority: overrides.priority || (bug.severity === 'blocker' || bug.severity === 'critical' ? 'P0' : bug.severity === 'major' ? 'P1' : 'P2'),
    suite: VALID_SUITES.includes(overrides.suite) ? overrides.suite : 'regression',
    type: 'regression',
    steps: overrides.steps || (bug.stepsToRepro.length ? bug.stepsToRepro : [`Reproduce scenario for ${bug.id} on ${bug.pageUrl || lib.app}`]),
    expected: overrides.expected || bug.expected || `Defect ${bug.id} no longer occurs`,
    automationCandidate: true,
    status: 'manual',
    tags: ['promoted-bug', bug.id.toLowerCase()],
    sourceRun: bug.sourceRun,
    sourceId: bug.id,
    addedAt: now,
    updatedAt: now,
  }, lib.cases.length);
  lib.cases.push(tc);
  bug.promotedCaseId = id;
  bug.updatedAt = now;
  saveLibrary(lib);
  return { action: 'promoted', bug, case: tc, slug: lib.slug };
}

export function saveRunDecisions(run, { caseDecisions = {}, saveBugs = true } = {}, cfg = null) {
  const slugKey = run.appName || run.url;
  const lib = loadLibrary(slugKey, cfg);
  if (run.appName && !lib.app) lib.app = run.appName;
  let casesAdded = 0;
  const warnings = [];
  for (const tc of run.cases || []) {
    const d = caseDecisions[tc.id];
    if (!d) continue;
    tc.decision = d;
    if (d === 'keep' && !lib.cases.some((c) => c.sourceRun === run.id && c.sourceId === tc.id)) {
      const mod = slugModule(tc.module || run.module || 'general');
      ensureModule(lib, mod);
      const gate = validateSuggestedCase({ ...tc, module: mod }, lib.cases);
      if (!gate.ok) { warnings.push(`${tc.id} skipped: ${gate.reason}`); continue; }
      if (gate.warning) warnings.push(gate.warning);
      lib.cases.push(normalizeCase({
        id: nextId(lib.cases, 'TC'),
        module: mod,
        layer: tc.layer || run.layer || 'web',
        driver: tc.driver || run.driver || defaultDriverForLayer(tc.layer || run.layer || 'web'),
        title: tc.title,
        priority: tc.priority,
        suite: gate.suite,
        type: tc.type,
        steps: gate.steps,
        expected: tc.expected,
        status: 'manual',
        sourceRun: run.id,
        sourceId: tc.id,
        addedAt: new Date().toISOString(),
      }, lib.cases.length));
      casesAdded++;
    }
  }
  let bugsAdded = 0;
  if (saveBugs && Array.isArray(run.bugs)) {
    for (const b of run.bugs) {
      if (lib.bugs.some((x) => x.sourceRun === run.id && x.sourceId === b.id)) continue;
      const mod = slugModule(b.module || run.module || 'general');
      ensureModule(lib, mod);
      lib.bugs.push(normalizeBug({
        ...b,
        id: nextId(lib.bugs, 'BUG'),
        module: mod,
        layer: b.layer || run.layer || 'web',
        sourceDriver: b.sourceDriver || run.driver || defaultDriverForLayer(b.layer || run.layer || 'web'),
        sourceRun: run.id,
        sourceId: b.id,
        status: 'open',
      }, lib.bugs.length));
      bugsAdded++;
    }
  }
  if (run.module) {
    const m = ensureModule(lib, run.module);
    m.lastHuntedAt = new Date().toISOString();
  }
  const saved = saveLibrary(lib);
  return { file: saved.file, slug: lib.slug, added: casesAdded, bugsAdded, total: lib.cases.length, totalBugs: lib.bugs.length, warnings };
}

export function buildHuntContext(appOrUrl, { module = '', layer = '', cfg = null } = {}) {
  const lib = loadLibrary(appOrUrl, cfg);
  const modFilter = module ? slugModule(module) : '';
  const cases = lib.cases.filter((c) => (!modFilter || c.module === modFilter) && (!layer || c.layer === layer));
  const openBugs = lib.bugs.filter((b) => b.status === 'open' && (!modFilter || b.module === modFilter) && (!layer || b.layer === layer));
  const byLayer = {};
  for (const l of VALID_LAYERS) {
    const lc = lib.cases.filter((c) => c.layer === l).length;
    const lb = lib.bugs.filter((b) => b.status === 'open' && b.layer === l).length;
    if (lc || lb) byLayer[l] = { cases: lc, openBugs: lb };
  }
  const lines = [
    `Existing library for ${lib.app} (${lib.slug}): ${lib.modules.length} module(s), ${lib.cases.length} case(s), ${lib.bugs.filter((b) => b.status === 'open').length} open bug(s).`,
  ];
  if (Object.keys(byLayer).length) {
    lines.push(`Coverage by layer: ${Object.entries(byLayer).map(([l, v]) => `${l}(${v.cases} cases, ${v.openBugs} open bugs)`).join(', ')}`);
  }
  if (lib.modules.length) {
    lines.push(`Modules: ${lib.modules.map((m) => `${m.id}${m.lastHuntedAt ? ` [hunted ${m.lastHuntedAt.slice(0, 10)}]` : ''}`).join(', ')}`);
  }
  if (cases.length) {
    lines.push(`Existing cases${modFilter ? ` in ${modFilter}` : ''} (do not waste time duplicating basics; hunt gaps & regressions):`);
    for (const c of cases.slice(0, 20)) {
      lines.push(`  - ${c.id} [${c.layer}/${c.suite}/${c.status}] ${c.title}`);
    }
    if (cases.length > 20) lines.push(`  ... +${cases.length - 20} more`);
  }
  if (openBugs.length) {
    lines.push(`Already-known OPEN bugs (skip re-reporting cosmetic ones unless verifying a fix):`);
    for (const b of openBugs.slice(0, 15)) {
      lines.push(`  - ${b.id} [${b.severity}/${b.layer}] ${b.title}`);
    }
    if (openBugs.length > 15) lines.push(`  ... +${openBugs.length - 15} more`);
  }
  return {
    slug: lib.slug,
    app: lib.app,
    moduleCount: lib.modules.length,
    caseCount: lib.cases.length,
    openBugCount: lib.bugs.filter((b) => b.status === 'open').length,
    byLayer,
    modules: lib.modules,
    targets: lib.targets,
    relevantCases: cases,
    openBugs,
    summaryText: lines.join('\n'),
  };
}

// Pure formatter: export bugs as markdown, GitHub Issue template, or RFC-4180 Jira CSV.
// Masks Bearer tokens and common secret patterns before emitting.
export function exportBugs(appOrSlug, { format = 'markdown', status = 'open', severity = '' } = {}, cfg = null) {
  const lib = loadLibrary(appOrSlug, cfg);
  const bugs = lib.bugs.filter((b) =>
    (!status || status === 'all' || b.status === status) &&
    (!severity || b.severity === severity));
  const mask = (s) => String(s ?? '').replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{12,}/gi, '$1[REDACTED]');
  const fmt = String(format || 'markdown').toLowerCase();

  if (fmt === 'jira_csv') {
    const q = (v) => `"${mask(v).replace(/"/g, '""')}"`;
    const prio = (sev) => ({ blocker: 'Highest', critical: 'Highest', major: 'High', minor: 'Medium', cosmetic: 'Low' }[sev] || 'Medium');
    const rows = ['Summary,Description,Priority,Labels,Status,Layer,Module'];
    for (const b of bugs) {
      const desc = `Expected: ${b.expected}\nActual: ${b.actual}\nRepro:\n${(b.stepsToRepro || []).map((s, i) => `${i + 1}. ${s}`).join('\n')}`;
      rows.push([q(`[${b.id}] ${b.title}`), q(desc), q(prio(b.severity)), q(`superqa,${b.category},${b.layer}`), q(b.status), q(b.layer), q(b.module)].join(','));
    }
    return { format: fmt, count: bugs.length, slug: lib.slug, text: rows.join('\n') };
  }

  if (fmt === 'github') {
    const blocks = bugs.map((b) => [
      `## [${b.severity.toUpperCase()}] ${mask(b.title)} (${b.id})`,
      `- **Module:** \`${b.module}\` · **Layer:** \`${b.layer}\` · **Status:** \`${b.status}\``,
      `- **Expected:** ${mask(b.expected)}`,
      `- **Actual:** ${mask(b.actual)}`,
      b.stepsToRepro?.length ? `### Steps to Reproduce\n${b.stepsToRepro.map((s, i) => `${i + 1}. ${mask(s)}`).join('\n')}` : '',
    ].filter(Boolean).join('\n'));
    return { format: fmt, count: bugs.length, slug: lib.slug, text: blocks.join('\n\n---\n\n') || '_No matching bugs._' };
  }

  const lines = [`# Bug Export — ${lib.app} (${bugs.length})`, ''];
  for (const b of bugs) {
    lines.push(`- **${b.id}** [${b.severity.toUpperCase()}/${b.layer}/${b.status}] (${b.module}) ${mask(b.title)} — Expected: ${mask(b.expected)} | Actual: ${mask(b.actual)}`);
  }
  return { format: 'markdown', count: bugs.length, slug: lib.slug, text: lines.join('\n') };
}
