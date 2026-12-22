// Reads .env (secrets, API keys) and superqa.config.json (apps, drivers, limits, safety lists).
// When installed globally (inside node_modules/) or when SUPERQA_HOME is set, user data
// (config, .env, logins.json, runs/, testcases/) lives in DATA_ROOT so upgrades never wipe it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_PACKAGED_INSTALL = APP_ROOT.includes(`${path.sep}node_modules${path.sep}`);
export const DATA_ROOT = process.env.SUPERQA_HOME
  ? path.resolve(process.env.SUPERQA_HOME)
  : (IS_PACKAGED_INSTALL ? path.join(os.homedir(), '.superqa') : APP_ROOT);

function ensureDataRoot() {
  if (DATA_ROOT === APP_ROOT) return;
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  const dstCfg = path.join(DATA_ROOT, 'superqa.config.json');
  const srcCfg = path.join(APP_ROOT, 'superqa.config.json');
  if (!fs.existsSync(dstCfg) && fs.existsSync(srcCfg)) fs.copyFileSync(srcCfg, dstCfg);
}
ensureDataRoot();

const envFile = fs.existsSync(path.join(DATA_ROOT, '.env'))
  ? path.join(DATA_ROOT, '.env')
  : path.join(APP_ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

// Every provider here speaks the OpenAI "chat completions" format, so one client covers all.
export const PROVIDERS = {
  xai:    { label: 'Grok (xAI)',            baseUrl: 'https://api.x.ai/v1',        keyEnv: 'XAI_API_KEY' },
  openai: { label: 'OpenAI',                baseUrl: 'https://api.openai.com/v1',  keyEnv: 'OPENAI_API_KEY' },
  ollama: { label: 'Local model (Ollama)',  baseUrl: 'http://127.0.0.1:11434/v1',  keyEnv: null },
  custom: { label: 'Custom OpenAI-compatible endpoint', baseUrl: null,             keyEnv: 'SUPERQA_API_KEY' },
  mock:   { label: 'Mock AI (self-test, no tokens)', baseUrl: null,                keyEnv: null },
};

export function loadConfig(overrides = {}) {
  const userFile = path.join(DATA_ROOT, 'superqa.config.json');
  const file = fs.existsSync(userFile) ? userFile : path.join(APP_ROOT, 'superqa.config.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.port = Number(process.env.SUPERQA_PORT || cfg.port || 4317);
  cfg.ai = { ...cfg.ai };
  cfg.ai.provider = overrides.provider || process.env.SUPERQA_PROVIDER || cfg.ai.provider || 'xai';
  cfg.ai.model = overrides.model || process.env.SUPERQA_MODEL || cfg.ai.model || '';
  const p = PROVIDERS[cfg.ai.provider];
  if (!p) throw new Error(`Unknown AI provider "${cfg.ai.provider}". Use one of: ${Object.keys(PROVIDERS).join(', ')}`);
  cfg.ai.label = p.label;
  cfg.ai.baseUrl = process.env.SUPERQA_BASE_URL || p.baseUrl;
  cfg.ai.apiKey = p.keyEnv ? process.env[p.keyEnv] || '' : '';
  cfg.ai.keyEnv = p.keyEnv;
  cfg.limits = { maxSteps: 40, maxTokens: 300000, maxMinutes: 15, ...cfg.limits };
  cfg.perf = { maxVus: 50, maxDurationSec: 300, allowProdLoad: false, ...cfg.perf };
  cfg.db = { readOnly: true, maxRows: 100, timeoutMs: 15000, connections: {}, ...cfg.db };
  cfg.drivers = cfg.drivers || {};
  cfg.dangerWords = cfg.dangerWords || [];
  cfg.secrets = cfg.secrets || [];
  cfg.apps = cfg.apps || [];
  return cfg;
}

// Secret values live only in .env as SECRET_<NAME>. The AI only ever sees {{secret:NAME}}.
export function secretValues(names) {
  const out = {};
  for (const n of names) {
    const v = process.env[`SECRET_${n}`];
    if (v) out[n] = v;
  }
  return out;
}

// Public view of the config: safe to send to the browser UI / MCP App (no keys, no secret values).
export function publicConfig(cfg) {
  return {
    ai: { provider: cfg.ai.provider, label: cfg.ai.label, model: cfg.ai.model || 'auto', keyPresent: !!cfg.ai.apiKey || !cfg.ai.keyEnv, keyEnv: cfg.ai.keyEnv },
    apps: cfg.apps.map((a) => ({ name: a.name, url: a.url, env: a.env || 'dev' })),
    allowProdVibe: !!cfg.allowProdVibe,
    secrets: cfg.secrets,
    limits: cfg.limits,
    perf: { maxVus: cfg.perf.maxVus, maxDurationSec: cfg.perf.maxDurationSec, allowProdLoad: !!cfg.perf.allowProdLoad },
    db: { readOnly: !!cfg.db.readOnly, maxRows: cfg.db.maxRows, timeoutMs: cfg.db.timeoutMs, connectionAliases: Object.keys(cfg.db.connections || {}) },
    drivers: Object.fromEntries(Object.entries(cfg.drivers || {}).map(([id, d]) => [id, { enabled: !!d.enabled }])),
  };
}
