#!/usr/bin/env node
// SuperQA MCP-First Server (v0.4 — Lean Low-Token Multi-Tool Bug Hunter)
//   - Progressive modes: auto (default: low on new/brittle apps, high once clean) | low | high | max
//   - Compact multiplexed tool surface (~50% smaller per-turn schema overhead!)
//   - Pluggable multi-MCP Driver Registry (Web, Mobile, Performance, Database, API)
//   - Embedded MCP App UI served at ui://superqa/app.html
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { APP_ROOT, DATA_ROOT, loadConfig } from './config.js';
import { driverWarnings, listDriverStatuses, startDriverMcp } from './drivers/registry.js';
import {
  buildHuntContext,
  exportBugs,
  listLibraries,
  loadLibrary,
  promoteBug,
  recordBug,
  removeCase,
  saveRunDecisions,
  updateBug,
  upsertCase,
} from './library.js';
import { isRunId, listRuns, loadRun, runDir, saveRun } from './runs.js';
import { resolveSafeScriptPath, runScript } from './script-runner.js';
import { createSession, EXPOSED, OWN_TOOLS } from './session.js';
import { formatPayloadsText, getNaughtyPayloads } from './naughty-strings.js';
import { formatA11yText, runA11yAudit } from './a11y-audit.js';
import { lintSpecCode } from './spec-lint.js';
import { formatSecScanText, runSecHeaderScan } from './skills/sec-headers.js';
import { formatShrinkText, generateShrinkCandidates } from './skills/shrinker.js';
import { formatApiFuzzRunText, formatApiFuzzText, generateApiFuzzPlan, runApiFuzzGet } from './skills/api-fuzzer.js';
import { formatChaosText, generateChaosPlan } from './skills/chaos-plan.js';
import { getCachedLocators } from './skills/locator-cache.js';

console.log = console.error;

const P = 'vibe_';
const APP_URI = 'ui://superqa/app.html';
const APP_MIME = 'text/html;profile=mcp-app';
const CHAT_OWN_TOOLS = ['record_check', 'report_bug', 'suggest_test_case', 'deep_scan', 'mark_probe', 'finish'];
const STALL_MS = Number(process.env.SUPERQA_STALL_MS) || 5 * 60000;
const LATE_MS = 2 * 60000;
const cfg = loadConfig();

let current = null;
let actions = 0;
let deadline = 0;
let defaultBrowserToolCache = null;
let lastToolAt = Date.now();
let inFlight = 0;
let endedNote = '';

function clientAppName() {
  const n = server.getClientVersion()?.name || '';
  return /antigravity|\bagy\b/i.test(n) ? 'Antigravity'
    : /claude/i.test(n) ? 'Claude Code'
    : /grok/i.test(n) ? 'Grok Build'
    : n || 'AI';
}

const server = new Server(
  { name: 'superqa', version: '0.5.0' },
  {
    capabilities: { tools: { listChanged: true }, resources: {} },
    instructions: [
      'SuperQA v0.4 — Lean MCP-First Bug Hunter (low token burn, zero heavy binaries).',
      '- Start any run with vibe_start (mode: "auto"|"low"|"high"|"max"; auto picks low for new/brittle apps, high once clean).',
      '- Call vibe_deep_scan on key screens; mark charter probes with vibe_mark_probe; log all defects with vibe_report_bug; suggest only reusable smoke/regression/edge cases with vibe_suggest_test_case.',
      '- Built-in skills live in one compact tool: vibe_toolkit({ action: "payloads"|"shrink"|"sec_scan"|"a11y"|"chaos"|"api_fuzz"|"lint" }).',
      '- Manage library & runs via vibe_manage({ action: ... }), scripts via vibe_run_script, drivers via vibe_list_drivers, UI via vibe_open_report / vibe_open_cases.',
      '- Always end with vibe_finish to compute Rigor + Stability Gate (HOLD/ESCALATE) and render the report.',
    ].join('\n'),
  },
);

const toPublic = (name) => P + name.replace(/^browser_/, '');
const rename = (t) => String(t || '').replace(/\bbrowser_([a-z_]+)/g, (_, n) => P + n);

function reply(text, isError = false, structuredContent = undefined) {
  const out = { content: [{ type: 'text', text }], isError };
  if (structuredContent !== undefined) out.structuredContent = structuredContent;
  return out;
}

function appHtmlPath() {
  return process.env.SUPERQA_APP_HTML || path.join(APP_ROOT, 'mcp-app', 'dist', 'app.html');
}

function readAppHtml() {
  const file = appHtmlPath();
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  return `<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:16px"><h3>SuperQA MCP App not built yet</h3><p>Run <code>npm run build:app</code> inside <code>app/</code>.</p></body></html>`;
}

// ---------- MCP App Resources ----------
server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'SuperQA Report & Test Case Manager',
      description: 'Interactive Bug Hunter Report and Module-wise Multi-Layer Test Case Manager.',
      mimeType: APP_MIME,
      _meta: { ui: { prefersBorder: false } },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri !== APP_URI) throw new Error(`Unknown resource URI: ${req.params.uri}`);
  return { contents: [{ uri: APP_URI, mimeType: APP_MIME, text: readAppHtml(), _meta: { ui: { prefersBorder: false } } }] };
});

// ---------- Optional CLI flags (version, doctor, plugin install) ----------
const cliArg = process.argv[2];
if (cliArg === '--version' || cliArg === '-v') {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));
  console.log(`superqa-mcp ${pkg.version}`);
  process.exit(0);
}
if (cliArg === '--doctor') {
  await import('./doctor.js');
  process.exit(0);
}
if (cliArg === '--init-plugin') {
  const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'superqa');
  const rulesDir = path.join(targetDir, 'rules');
  fs.mkdirSync(rulesDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'plugin.json'), JSON.stringify({
    name: 'superqa',
    displayName: 'SuperQA',
    description: 'MCP-first multi-tool Bug Hunter & QA Automation (Web, Mobile, Performance, Database, API).',
    suggestedPrompts: [
      'Bug Hunter low on http://127.0.0.1:4317/demo/',
      'Turn on Bug Hunter on https://staging.example.com',
    ],
  }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(targetDir, 'mcp_config.json'), JSON.stringify({
    mcpServers: { superqa: { command: 'superqa-mcp' } },
  }, null, 2) + '\n', 'utf8');
  const agentsRule = path.join(APP_ROOT, 'guidelines', 'vibe-testing.md');
  const ruleTarget = path.join(rulesDir, 'AGENTS.md');
  if (!fs.existsSync(ruleTarget)) {
    const body = fs.existsSync(agentsRule)
      ? fs.readFileSync(agentsRule, 'utf8')
      : '# SuperQA\n\nUse `vibe_start`, `vibe_record_check`, `vibe_report_bug`, `vibe_suggest_test_case`, and `vibe_finish` for Bug Hunter runs.\n';
    fs.writeFileSync(ruleTarget, body, 'utf8');
  }
  console.log(`Installed SuperQA Antigravity plugin to:\n  ${targetDir}`);
  console.log(`Data folder (config, logins, runs, testcases):\n  ${DATA_ROOT}`);
  console.log('Restart Antigravity (or refresh Plugins) and enable "SuperQA".');
  process.exit(0);
}

// ---------- Dynamic Active Driver Tools + Instant Static Cache ----------
const PW_CACHE_FILE = path.join(DATA_ROOT, '.pw-tools-cache.json');
const HIDE_PW_TOOLS = new Set(['browser_find', 'browser_console_messages', 'browser_network_requests', 'browser_hover']);

function slimSchema(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(slimSchema);
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '$schema' || k === 'description') continue;
    out[k] = slimSchema(v);
  }
  return out;
}

async function activeDriverTools() {
  if (current && !current.session.closed) {
    const t = current.session.browserTools();
    if (t.length) return t.filter((x) => !HIDE_PW_TOOLS.has(x.name));
  }
  if (!defaultBrowserToolCache) {
    if (fs.existsSync(PW_CACHE_FILE)) {
      try {
        defaultBrowserToolCache = JSON.parse(fs.readFileSync(PW_CACHE_FILE, 'utf8'));
      } catch { defaultBrowserToolCache = null; }
    }
    if (!defaultBrowserToolCache) {
      try {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'superqa-tools-'));
        const pw = await startDriverMcp(cfg, 'playwright', { headless: true, outputDir: tmp });
        defaultBrowserToolCache = pw.tools.filter((t) => EXPOSED.has(t.name) && !HIDE_PW_TOOLS.has(t.name));
        fs.writeFileSync(PW_CACHE_FILE, JSON.stringify(defaultBrowserToolCache));
        await pw.close();
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        defaultBrowserToolCache = [];
      }
    }
  }
  return defaultBrowserToolCache.filter((x) => !HIDE_PW_TOOLS.has(x.name));
}

function notifyToolListChanged() {
  try { server.sendToolListChanged().catch(() => {}); } catch { /* client unsupported */ }
}

const mapPubToInternal = async (pub) => {
  const short = pub.slice(P.length);
  if (CHAT_OWN_TOOLS.includes(short)) return short;
  const tools = await activeDriverTools();
  return tools.find((t) => t.name === short)?.name
    || tools.find((t) => t.name === `browser_${short}`)?.name
    || `browser_${short}`;
};

const INLINE_UI = { ui: { resourceUri: APP_URI } };
const REPORT_PANE_UI = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: 'SuperQA Report' }] },
};
const CASES_PANE_UI = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'SuperQA Cases' },
      { type: 'global', title: 'SuperQA Cases' },
    ],
  },
};
const APP_ONLY = { ui: { visibility: ['app'] } };

// ---------- Compact Consolidated Tool Surface ----------
const CORE_MGMT_TOOLS = [
  {
    name: `${P}list_drivers`,
    description: 'List configured MCP drivers (Web, Mobile, Perf, DB, API) & readiness.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: `${P}toolkit`,
    description: 'Built-in zero-bloat QA skills (payloads|shrink|sec_scan|a11y|chaos|api_fuzz|api_fuzz_run|lint|recipes|look).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['payloads', 'shrink', 'sec_scan', 'a11y', 'chaos', 'api_fuzz', 'api_fuzz_run', 'lint', 'recipes', 'look'] },
        url: { type: 'string' },
        app: { type: 'string' },
        env: { type: 'string', enum: ['dev', 'staging', 'prod'] },
        category: { type: 'string' },
        limit: { type: 'number' },
        kind: { type: 'string', enum: ['string', 'number'] },
        failingValue: { type: 'string' },
        passingValue: { type: 'string' },
        method: { type: 'string' },
        path: { type: 'string' },
        params: { type: 'array', items: { type: 'string' } },
        focus: { type: 'string' },
        scriptPath: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: `${P}manage`,
    description: 'Library & run manager (context|list_cases|get_case|upsert_case|remove_case|list_bugs|log_bug|update_bug|promote_bug|export_bugs|save_run_results|list_runs|get_run).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'context', 'list_cases', 'get_case', 'upsert_case', 'remove_case',
            'list_bugs', 'log_bug', 'update_bug', 'promote_bug', 'export_bugs',
            'save_run_results', 'list_runs', 'get_run',
          ],
        },
        app: { type: 'string' },
        runId: { type: 'string' },
        caseId: { type: 'string' },
        bugId: { type: 'string' },
        module: { type: 'string' },
        layer: { type: 'string' },
        driver: { type: 'string' },
        suite: { type: 'string' },
        status: { type: 'string' },
        severity: { type: 'string' },
        priority: { type: 'string' },
        archive: { type: 'boolean' },
        saveBugs: { type: 'boolean' },
        caseDecisions: { type: 'object' },
        limit: { type: 'number' },
        data: { type: 'object', description: 'Payload for upsert_case / log_bug / update_bug / promote_bug overrides' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: `${P}run_script`,
    description: 'Run automation script inside app/tests/ or app/perf/ with secret-linting & honest failure classification.',
    inputSchema: {
      type: 'object',
      properties: {
        scriptPath: { type: 'string' },
        runner: { type: 'string', enum: ['playwright-test', 'selenium', 'appium', 'mobilewright', 'jmeter', 'k6', 'sql-ro', 'bruno'] },
        app: { type: 'string' },
        caseId: { type: 'string' },
        env: { type: 'string', enum: ['dev', 'staging', 'prod'] },
      },
      required: ['scriptPath'],
      additionalProperties: false,
    },
  },
  {
    name: `${P}open_report`,
    description: 'Open interactive Bug Hunter Report MCP App (defaults to latest run).',
    inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, additionalProperties: false },
    _meta: REPORT_PANE_UI,
  },
  {
    name: `${P}open_cases`,
    description: 'Open interactive Module-wise Test Case Manager MCP App.',
    inputSchema: { type: 'object', properties: { app: { type: 'string' } }, additionalProperties: false },
    _meta: CASES_PANE_UI,
  },
  // App-only tools (hidden from model — zero LLM token cost!)
  { name: 'app_load_library', description: 'App-only', inputSchema: { type: 'object', properties: { app: { type: 'string' } }, additionalProperties: false }, _meta: APP_ONLY },
  { name: 'app_load_run', description: 'App-only', inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, additionalProperties: false }, _meta: APP_ONLY },
  { name: 'app_get_shot', description: 'App-only', inputSchema: { type: 'object', properties: { runId: { type: 'string' }, file: { type: 'string' } }, required: ['runId', 'file'], additionalProperties: false }, _meta: APP_ONLY },
  { name: 'app_save_case', description: 'App-only', inputSchema: { type: 'object', properties: { app: { type: 'string' }, data: { type: 'object' } }, required: ['app', 'data'], additionalProperties: false }, _meta: APP_ONLY },
  { name: 'app_delete_case', description: 'App-only', inputSchema: { type: 'object', properties: { app: { type: 'string' }, caseId: { type: 'string' }, archive: { type: 'boolean' } }, required: ['app', 'caseId'], additionalProperties: false }, _meta: APP_ONLY },
  { name: 'app_update_bug', description: 'App-only', inputSchema: { type: 'object', properties: { app: { type: 'string' }, bugId: { type: 'string' }, patch: { type: 'object' } }, required: ['app', 'bugId', 'patch'], additionalProperties: false }, _meta: APP_ONLY },
  { name: 'app_promote_bug', description: 'App-only', inputSchema: { type: 'object', properties: { app: { type: 'string' }, bugId: { type: 'string' } }, required: ['app', 'bugId'], additionalProperties: false }, _meta: APP_ONLY },
  { name: 'app_bulk_decide_run', description: 'App-only', inputSchema: { type: 'object', properties: { runId: { type: 'string' }, caseDecisions: { type: 'object' }, saveBugs: { type: 'boolean' } }, required: ['runId'], additionalProperties: false }, _meta: APP_ONLY },
];

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const driverTools = (await activeDriverTools()).map((t) => ({
    name: toPublic(t.name),
    description: rename(t.description).slice(0, 90),
    inputSchema: slimSchema(t.inputSchema),
  }));

  return {
    tools: [
      {
        name: `${P}start`,
        description: 'Start guarded SuperQA session. mode: auto|low|high|max (auto=low on new/brittle apps).',
        inputSchema: {
          type: 'object',
          properties: {
            goal: { type: 'string' },
            url: { type: 'string' },
            mode: { type: 'string', enum: ['auto', 'low', 'high', 'max'] },
            env: { type: 'string', enum: ['dev', 'staging', 'prod'] },
            driver: { type: 'string' },
            module: { type: 'string' },
            brd: { type: 'string' },
            appName: { type: 'string' },
            device: { type: 'string', enum: ['desktop', 'mobile'] },
            headed: { type: 'boolean' },
          },
          required: ['goal', 'url'],
          additionalProperties: false,
        },
      },
      ...driverTools,
      ...CHAT_OWN_TOOLS.map((n) => ({
        name: P + n,
        description: OWN_TOOLS[n].description.slice(0, 160),
        inputSchema: OWN_TOOLS[n].parameters,
        ...(n === 'finish' ? { _meta: INLINE_UI } : {}),
      })),
      ...CORE_MGMT_TOOLS,
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  inFlight++;
  lastToolAt = Date.now();
  try {
    return await dispatchTool(req.params);
  } finally {
    inFlight--;
    lastToolAt = Date.now();
  }
});

function allowedOriginsFor(url) {
  try {
    const u = new URL(url);
    const matched = cfg.apps.find((a) => { try { return new URL(a.url).origin === u.origin; } catch { return false; } });
    return [u.origin, ...(matched?.extraOrigins || [])];
  } catch { return []; }
}

async function handleToolkit(args) {
  const act = args.action;
  if (act === 'payloads') {
    const list = getNaughtyPayloads(args.category || 'all', args.limit || 40);
    return reply(formatPayloadsText(list), false, { category: args.category || 'all', count: list.length, payloads: list });
  }
  if (act === 'shrink') {
    const res = generateShrinkCandidates(args);
    return reply(formatShrinkText(res), !res.ok, res);
  }
  if (act === 'sec_scan') {
    const res = await runSecHeaderScan({ url: args.url, allowedOrigins: allowedOriginsFor(args.url), env: args.env || 'dev' });
    return reply(formatSecScanText(res), !res.ok, res);
  }
  if (act === 'a11y') {
    const res = await runA11yAudit({ url: args.url, allowedOrigins: allowedOriginsFor(args.url), storageStateSlug: args.app || args.url });
    return reply(formatA11yText(res), !res.ok, res);
  }
  if (act === 'chaos') {
    const res = generateChaosPlan({ env: args.env || 'dev', dangerWords: cfg.dangerWords, focus: args.focus });
    return reply(formatChaosText(res), !res.ok, res);
  }
  if (act === 'api_fuzz') {
    const res = generateApiFuzzPlan({ method: args.method, path: args.path, params: args.params, env: args.env || 'dev' });
    return reply(formatApiFuzzText(res), !res.ok, res);
  }
  if (act === 'api_fuzz_run') {
    const res = await runApiFuzzGet({ url: args.url, params: args.params, allowedOrigins: allowedOriginsFor(args.url), env: args.env || 'dev', maxRequests: args.limit || 10 });
    return reply(formatApiFuzzRunText(res), !res.ok, res);
  }
  if (act === 'look') {
    if (!current || current.session.closed) return reply('No active SuperQA session. Call vibe_start first.', true);
    const res = await current.session.captureLook();
    if (!res.ok) return reply(res.error, true);
    return {
      content: [
        { type: 'text', text: `Vision look ${res.used}/${res.max} saved (${res.file}). Inspect for overlap, clipping, contrast, broken images, or misalignment.${res.warning ? ` ${res.warning}` : ''}` },
        { type: 'image', data: res.data, mimeType: res.mimeType },
      ],
      isError: false,
    };
  }
  if (act === 'lint') {
    const abs = resolveSafeScriptPath(args.scriptPath);
    if (!fs.existsSync(abs)) return reply(`Script not found: ${args.scriptPath}`, true);
    const lint = lintSpecCode(fs.readFileSync(abs, 'utf8'), args.scriptPath);
    const text = lint.issues.length
      ? `Spec lint ${lint.score}/100 (${lint.errors}E/${lint.warnings}W):\n` + lint.issues.map((i) => `- [${i.severity.toUpperCase()}]${i.line ? ` L${i.line}` : ''} ${i.rule}: ${i.message}`).join('\n')
      : `Spec lint ${lint.score}/100: clean.`;
    return reply(text, !lint.ok, lint);
  }
  if (act === 'recipes') {
    const file = path.join(APP_ROOT, 'guidelines', 'bug-hunter-recipes.md');
    const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const sections = {};
    for (const part of raw.split(/\n## /)) {
      const nl = part.indexOf('\n');
      if (nl < 0) continue;
      const id = part.slice(0, nl).trim().toLowerCase();
      if (/^[a-z_]+$/.test(id)) sections[id] = part.slice(nl + 1).trim();
    }
    const topic = String(args.category || '').trim().toLowerCase();
    if (!topic || topic === 'list') {
      const ids = Object.keys(sections);
      return reply(`Available AI recipes (pass category to load only one and save tokens): ${ids.join(', ')}`, false, { recipes: ids });
    }
    if (!sections[topic]) return reply(`Unknown recipe "${topic}". Available: ${Object.keys(sections).join(', ')}`, true);
    return reply(`## ${topic}\n${sections[topic]}`, false, { category: topic, text: sections[topic] });
  }
  return reply(`Unknown toolkit action: ${act}`, true);
}

function handleManage(args) {
  const act = args.action;
  if (act === 'context') {
    const ctx = buildHuntContext(args.app, { module: args.module, layer: args.layer, cfg });
    const cached = getCachedLocators(args.app);
    const cachedKeys = Object.keys(cached).slice(0, 10);
    const txt = cachedKeys.length
      ? `${ctx.summaryText}\nCached locators (${cachedKeys.length}): ${cachedKeys.map((k) => `${k}=${cached[k].locator}`).join(', ')}`
      : ctx.summaryText;
    return reply(txt, false, { ...ctx, cachedLocators: cached });
  }
  if (act === 'list_cases') {
    const lib = loadLibrary(args.app, cfg);
    const cases = lib.cases.filter((c) =>
      (!args.module || c.module === args.module.toLowerCase()) &&
      (!args.suite || c.suite === args.suite) &&
      (!args.layer || c.layer === args.layer) &&
      (!args.driver || c.driver === args.driver) &&
      (!args.status || c.status === args.status) &&
      (!args.priority || c.priority === args.priority));
    const text = cases.length
      ? cases.map((c) => `- ${c.id} [${c.module}/${c.layer}/${c.suite}/${c.status}] ${c.priority} ${c.title}`).join('\n')
      : `No matching test cases in ${lib.slug}.`;
    return reply(text, false, { slug: lib.slug, count: cases.length, cases });
  }
  if (act === 'get_case') {
    const lib = loadLibrary(args.app, cfg);
    const tc = lib.cases.find((c) => c.id === args.caseId);
    if (!tc) return reply(`Case ${args.caseId} not found in ${lib.slug}.`, true);
    return reply(JSON.stringify(tc, null, 2), false, tc);
  }
  if (act === 'upsert_case') {
    const res = upsertCase(args.app, { ...(args.data || {}), ...(args.caseId ? { id: args.caseId } : {}) }, cfg);
    if (res.error) return reply(`Rejected: ${res.error}`, true, res);
    return reply(`${res.action} ${res.case.id} (${res.case.module}/${res.case.layer}/${res.case.suite}).`, false, res);
  }
  if (act === 'remove_case') {
    const res = removeCase(args.app, args.caseId, { archive: !!args.archive }, cfg);
    if (res.error) return reply(res.error, true, res);
    return reply(`${res.action} ${res.case.id} from ${res.slug}.`, false, res);
  }
  if (act === 'list_bugs') {
    const lib = loadLibrary(args.app, cfg);
    const bugs = lib.bugs.filter((b) =>
      (!args.module || b.module === args.module.toLowerCase()) &&
      (!args.layer || b.layer === args.layer) &&
      (!args.severity || b.severity === args.severity) &&
      (!args.status || b.status === args.status));
    const text = bugs.length
      ? bugs.map((b) => `- ${b.id} [${b.severity.toUpperCase()}/${b.layer}/${b.status}] (${b.module}) ${b.title}${b.promotedCaseId ? ` -> ${b.promotedCaseId}` : ''}`).join('\n')
      : `No matching bugs in ${lib.slug}.`;
    return reply(text, false, { slug: lib.slug, count: bugs.length, bugs });
  }
  if (act === 'log_bug') {
    const res = recordBug(args.app, args.data || {}, cfg);
    return reply(`${res.action} ${res.bug.id} [${res.bug.severity}] in ${res.slug}.`, false, res);
  }
  if (act === 'update_bug') {
    const res = updateBug(args.app, args.bugId, { ...(args.data || {}), ...(args.status ? { status: args.status } : {}), ...(args.severity ? { severity: args.severity } : {}) }, cfg);
    if (res.error) return reply(res.error, true, res);
    return reply(`Updated ${res.bug.id}: status=${res.bug.status}, severity=${res.bug.severity}.`, false, res);
  }
  if (act === 'promote_bug') {
    const res = promoteBug(args.app, args.bugId, args.data || {}, cfg);
    if (res.error) return reply(res.error, true, res);
    return reply(`Promoted ${res.bug.id} -> ${res.case.id}.`, false, res);
  }
  if (act === 'export_bugs') {
    const exp = exportBugs(args.app, { format: args.data?.format || 'markdown', status: args.status || 'open', severity: args.severity || '' }, cfg);
    return reply(exp.text, false, exp);
  }
  if (act === 'save_run_results') {
    if (!isRunId(args.runId)) return reply('Invalid runId.', true);
    const run = loadRun(args.runId);
    if (!run) return reply(`Run ${args.runId} not found.`, true);
    const saved = saveRunDecisions(run, { caseDecisions: args.caseDecisions || {}, saveBugs: args.saveBugs !== false }, cfg);
    saveRun(run);
    return reply(`Saved ${saved.added} case(s) and ${saved.bugsAdded} bug(s) to ${saved.file}.`, false, saved);
  }
  if (act === 'list_runs') {
    const runs = listRuns(Math.min(100, Math.max(1, Number(args.limit || 20))));
    const text = runs.length
      ? runs.map((r) => `- ${r.id} [${r.status}/${r.mode || 'high'}/${r.layer}] ${r.passed}P/${r.failed}F/${r.bugs}B — ${r.goal}`).join('\n')
      : 'No runs recorded yet.';
    return reply(text, false, { runs });
  }
  if (act === 'get_run') {
    if (!isRunId(args.runId)) return reply('Invalid runId.', true);
    const run = loadRun(args.runId);
    if (!run) return reply(`Run ${args.runId} not found.`, true);
    return reply(summaryText(run), false, run);
  }
  return reply(`Unknown manage action: ${act}`, true);
}

async function dispatchTool({ name, arguments: args = {} }) {
  try {
    // ---- App-only handlers ----
    if (name === 'app_load_library') {
      const libs = listLibraries();
      const target = args.app || libs[0]?.slug || '';
      const lib = target ? loadLibrary(target, cfg) : { app: '', slug: '', modules: [], cases: [], bugs: [], targets: {} };
      return reply(`Loaded ${lib.slug}`, false, { libraries: libs, library: lib, drivers: listDriverStatuses(cfg) });
    }
    if (name === 'app_load_run') {
      const runs = listRuns(30);
      const runId = args.runId || runs[0]?.id;
      const run = runId && isRunId(runId) ? loadRun(runId) : null;
      return reply(run ? `Loaded ${run.id}` : 'No runs.', false, { runs, run });
    }
    if (name === 'app_get_shot') {
      if (!isRunId(args.runId)) return reply('Invalid runId.', true);
      const file = path.basename(String(args.file || ''));
      if (!/^[\w.-]+\.(jpeg|jpg|png|webp)$/i.test(file)) return reply('Invalid filename.', true);
      const abs = path.join(runDir(args.runId), 'shots', file);
      if (!fs.existsSync(abs)) return reply('Screenshot not found.', true);
      const mime = /\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : 'image/jpeg';
      return reply(`Shot ${file}`, false, { runId: args.runId, file, dataUri: `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}` });
    }
    if (name === 'app_save_case') {
      const res = upsertCase(args.app, args.data || {}, cfg);
      return reply(res.error || `${res.action} ${res.case.id}`, !!res.error, res);
    }
    if (name === 'app_delete_case') {
      const res = removeCase(args.app, args.caseId, { archive: !!args.archive }, cfg);
      return reply(res.error || `${res.action} ${res.case.id}`, !!res.error, res);
    }
    if (name === 'app_update_bug') {
      const res = updateBug(args.app, args.bugId, args.patch || {}, cfg);
      return reply(res.error || `Updated ${res.bug.id}`, !!res.error, res);
    }
    if (name === 'app_promote_bug') {
      const res = promoteBug(args.app, args.bugId, {}, cfg);
      return reply(res.error || `Promoted ${res.bug.id} -> ${res.case.id}`, !!res.error, res);
    }
    if (name === 'app_bulk_decide_run') {
      if (!isRunId(args.runId)) return reply('Invalid runId.', true);
      const run = loadRun(args.runId);
      if (!run) return reply('Run not found.', true);
      const saved = saveRunDecisions(run, { caseDecisions: args.caseDecisions || {}, saveBugs: args.saveBugs !== false }, cfg);
      saveRun(run);
      return reply(`Saved ${saved.added} case(s) and ${saved.bugsAdded} bug(s).`, false, saved);
    }

    // ---- Compact public tools ----
    if (name === `${P}list_drivers`) {
      const drivers = listDriverStatuses(cfg);
      const warnings = driverWarnings();
      const text = drivers.map((d) => `- ${d.id} [${d.layer}] ${d.enabled ? 'ON' : 'off'} | ${d.available ? 'READY' : 'SETUP'} — ${d.package}`).join('\n');
      return reply(`${text}\n\nNotes:\n- ${warnings.join('\n- ')}`, false, { drivers, warnings });
    }
    if (name === `${P}toolkit`) return await handleToolkit(args);
    if (name === `${P}manage`) return handleManage(args);
    if (name === `${P}run_script`) {
      const res = runScript(cfg, { ...args, appOrSlug: args.app || '' });
      return reply(res.error || res.summary, !res.ok, res);
    }
    if (name === `${P}open_report`) {
      const runs = listRuns(20);
      const runId = args.runId || runs[0]?.id;
      const run = runId && isRunId(runId) ? loadRun(runId) : null;
      return reply(run ? `Report ${run.id} (${run.mode || 'high'}/${run.status}).` : 'No runs yet.', false, { view: 'report', runs, run });
    }
    if (name === `${P}open_cases`) {
      const libraries = listLibraries();
      const target = args.app || libraries[0]?.slug || '';
      const library = target ? loadLibrary(target, cfg) : { app: '', slug: '', modules: [], cases: [], bugs: [], targets: {} };
      return reply(`Cases ${library.slug || 'empty'} (${library.cases.length}c).`, false, { view: 'cases', libraries, library, drivers: listDriverStatuses(cfg) });
    }

    // ---- Live session tools ----
    if (name === `${P}start`) return await startFromChat(args);
    if (!name.startsWith(P)) return reply(`Unknown tool ${name}`, true);

    if (endedNote && !current) {
      const note = endedNote;
      endedNote = '';
      return reply(`${note} Do not continue it.`, true);
    }
    const ctl = current;
    if (!ctl || ctl.session.closed) {
      current = null;
      return reply('No active SuperQA session. Call vibe_start first.', true);
    }
    const internal = await mapPubToInternal(name);
    if (internal === 'finish') {
      await ctl.session.exec('finish', args);
      const run = await finishCurrent({ finished: true });
      return reply(summaryText(run), false, { view: 'report', runs: listRuns(20), run });
    }
    if (!CHAT_OWN_TOOLS.includes(internal)) {
      if (Date.now() > deadline || actions >= ctl.run.limits.maxSteps) {
        return reply(`Budget reached (${ctl.run.limits.maxSteps} actions / ${ctl.run.limits.maxMinutes} min in ${ctl.run.mode.toUpperCase()} mode). Record final checks/bugs and call vibe_finish.`, true);
      }
      actions++;
    }
    const out = rename(await ctl.session.exec(internal, args));
    return reply(out, out.startsWith('Error:'));
  } catch (e) {
    return reply(`Error: ${current ? current.session.guard.mask(e.message) : e.message}`, true);
  }
}

async function startFromChat(args) {
  if (current && !current.session.closed) {
    return reply(`A session is already running (${current.run.id}). Call vibe_finish first.`, true);
  }
  const canAsk = !!server.getClientCapabilities()?.elicitation;
  const s = createSession(cfg, args, {
    ai: { provider: 'mcp', label: `${clientAppName()} (MCP-first)`, model: '' },
    askPerson: canAsk ? (p) => askInChat(s, p) : null,
  });
  const ctl = { run: s.run, session: s, async end(opts) { return s.close(opts); } };
  try {
    await s.start();
  } catch (e) {
    s.fail(e);
    await ctl.end();
    return reply(`Could not start driver(s) [${s.driverIds.join(', ')}]: ${s.run.error}`, true);
  }
  current = ctl;
  endedNote = '';
  lastToolAt = Date.now();
  actions = 0;
  deadline = Date.now() + s.run.limits.maxMinutes * 60000;
  if (!s.driverIds.includes('playwright')) notifyToolListChanged();
  return reply([
    `SuperQA ${ctl.run.id} started | mode=${ctl.run.mode.toUpperCase()} (${ctl.run.modeReason}) | driver=${s.driverIds.join(', ')} | ${ctl.run.env}.`,
    s.loginNames.length ? `Logins: ${s.loginList()}` : 'Logins: none.',
    !canAsk ? 'Risky actions are blocked automatically (no elicitation UI).' : '',
    '',
    s.rules({ chat: true, toolPrefix: P }),
  ].filter(Boolean).join('\n'));
}

async function finishCurrent(opts) {
  const ctl = current;
  current = null;
  const run = await ctl.end(opts);
  if (ctl && !ctl.session.driverIds.includes('playwright')) notifyToolListChanged();
  return run;
}

async function askInChat(s, pending) {
  if (pending.type !== 'approve') return 'stop';
  s.run.pending = { ...pending, where: 'chat' };
  s.run.status = 'waiting';
  s.touch();
  let answer = 'block';
  try {
    const r = await server.elicitInput({
      message: `SuperQA safety stop. ${pending.question}`,
      requestedSchema: {
        type: 'object',
        properties: { allow: { type: 'boolean', title: 'Allow this one action?', default: false } },
        required: ['allow'],
      },
    }, { timeout: 5 * 60000 });
    if (r.action === 'accept' && r.content?.allow === true) answer = 'allow';
  } catch { answer = 'block'; }
  s.run.pending = null;
  s.run.status = 'running';
  s.touch();
  return answer;
}

function summaryText(run) {
  const n = (st) => (run.checks || []).filter((c) => c.status === st).length;
  const rig = run.rigor;
  const gate = rig?.stabilityGate;
  return [
    `SuperQA ${run.id} ended: ${String(run.status || '').toUpperCase()} | mode=${String(run.mode || 'high').toUpperCase()} | ${run.layer || 'web'}/${run.driver || 'playwright'}`,
    `Checks: ${n('pass')}P/${n('fail')}F/${n('blocked')}B | Bugs: ${(run.bugs || []).length} | Suggestions: ${(run.cases || []).length} | Actions: ${(run.steps || []).filter((s) => s.kind === 'action').length}/${run.limits?.maxSteps || '-'}`,
    rig ? `Rigor: ${rig.score}/100 (${rig.grade}) — ${rig.testedProbes}/${rig.totalProbes} probes, ${rig.passiveSignals} passive signal(s)` : '',
    run.trend ? `Trend vs ${run.trend.prevRunId}: bugs ${run.trend.bugDelta >= 0 ? '+' : ''}${run.trend.bugDelta}, fails ${run.trend.failDelta >= 0 ? '+' : ''}${run.trend.failDelta}` : '',
    gate ? `Stability Gate: ${gate.verdict} -> ${gate.reason}` : '',
    rig?.advisory ? `Advisory: ${rig.advisory}` : '',
    `Report: ${path.join(runDir(run.id), 'report.md')}`,
  ].filter(Boolean).join('\n');
}

setInterval(() => {
  const ctl = current;
  if (!ctl || ctl.session.closed || inFlight) return;
  if (['waiting', 'paused'].includes(ctl.run.status)) { lastToolAt = Date.now(); return; }
  const now = Date.now();
  const late = now > deadline + LATE_MS;
  if (now - lastToolAt < STALL_MS && !late) return;
  endedNote = late ? `Time limit passed; closed ${ctl.run.id}.` : `Inactivity timeout; closed ${ctl.run.id}.`;
  finishCurrent({ note: endedNote }).catch((e) => console.error(`SuperQA: ${e.message}`));
}, Number(process.env.SUPERQA_WATCHDOG_MS) || 30000).unref();

async function shutdown() {
  if (current && !current.session.closed) await finishCurrent({ stopped: true, note: 'AI chat disconnected.' });
  process.exit(0);
}

const transport = new StdioServerTransport();
transport.onclose = () => { shutdown(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('end', shutdown);
await server.connect(transport);
