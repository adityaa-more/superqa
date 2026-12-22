// `npm run doctor`: checks Node, packages, config, browser, AI, and ALL configured multi-tool MCP drivers.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { APP_ROOT, DATA_ROOT, loadConfig } from './config.js';
import { driverWarnings, listDriverStatuses, startDriverMcp } from './drivers/registry.js';
import { chooseModel, createLlm, listModels } from './llm.js';

let problems = 0;
const ok = (m) => console.log(`  OK    ${m}`);
const bad = (m, fix) => { problems++; console.log(`  FIX   ${m}\n        -> ${fix}`); };
const info = (m) => console.log(`        ${m}`);

console.log('\nSuperQA doctor\n');
info(`Data root: ${DATA_ROOT}`);

// 1. Node
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj > 20 || (maj === 20 && min >= 12)) ok(`Node.js ${process.versions.node}`);
else bad(`Node.js ${process.versions.node} is too old`, 'Install Node.js 22 LTS or newer from https://nodejs.org');

// 2. Packages
if (fs.existsSync(path.join(APP_ROOT, 'node_modules', '@playwright', 'mcp', 'cli.js'))) ok('Playwright MCP is installed');
else bad('Playwright MCP is not installed', 'Run: npm install   (inside the app folder)');

if (fs.existsSync(path.join(APP_ROOT, 'mcp-app', 'dist', 'app.html'))) ok('Embedded MCP App bundle built (mcp-app/dist/app.html)');
else info('MCP App UI not built yet (run: npm run build:app)');

// 3. Config + .env
let cfg;
try { cfg = loadConfig(); ok(`Config read: ${cfg.apps.length} app(s), AI provider "${cfg.ai.provider}"`); } catch (e) { bad(`superqa.config.json: ${e.message}`, 'Fix the JSON in superqa.config.json'); }
if (!fs.existsSync(path.join(DATA_ROOT, '.env'))) info('No .env file (fine for MCP-first chat mode; needed only for API-key mode or SECRET_* logins).');

// 4. Port
if (cfg) {
  const free = await new Promise((r) => { const s = net.createServer().once('error', () => r(false)).once('listening', () => s.close(() => r(true))).listen(cfg.port, '127.0.0.1'); });
  if (free) ok(`Port ${cfg.port} is free (used only for standalone npm start UI)`);
  else info(`Port ${cfg.port} is in use (standalone UI only; MCP-first mode does not bind any port)`);
}

// 5. Multi-tool MCP drivers
if (cfg) {
  console.log('\nMCP Driver Readiness:');
  for (const d of listDriverStatuses(cfg)) {
    const tag = `${d.id.padEnd(13)} [${d.layer.padEnd(6)}] ${d.enabled ? 'ON ' : 'off'}`;
    if (d.available) ok(`${tag} — ${d.statusNote}`);
    else info(`WAIT  ${tag} — ${d.statusNote}`);
  }
  console.log('');
  for (const w of driverWarnings()) info(`NOTE: ${w}`);
  console.log('');
}

// 6. Browser (Playwright smoke)
if (cfg) {
  try {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'superqa-doctor-'));
    const mcp = await startDriverMcp(cfg, 'playwright', { headless: true, browser: cfg.browser || 'chrome', outputDir: out });
    const r = await mcp.call('browser_navigate', { url: 'about:blank' });
    await mcp.close();
    fs.rmSync(out, { recursive: true, force: true });
    if (r.isError) throw new Error(r.text.slice(0, 300));
    ok(`Browser works (${cfg.browser || 'chrome'}), ${mcp.tools.length} browser tools available`);
  } catch (e) {
    bad(`Browser did not start: ${e.message.split('\n')[0]}`, 'Install Google Chrome, or set "browser": "msedge" in superqa.config.json. Or run: npx playwright install chromium');
  }
}

// 7. Optional API-key AI check
if (cfg) {
  const ai = cfg.ai;
  if (ai.provider === 'mock') info('AI provider is "mock" (self-test only).');
  else if (ai.keyEnv && !ai.apiKey) info(`No ${ai.keyEnv} in .env (MCP-first mode works without it; set it only for npm start / nightly CLI runs).`);
  else {
    try {
      const ids = await listModels(ai.baseUrl, ai.apiKey);
      ok(`${ai.label} reachable, ${ids.length} models on this account`);
      const model = ai.model || chooseModel(ids);
      if (ai.model && !ids.includes(ai.model)) bad(`SUPERQA_MODEL "${ai.model}" is not on this account`, 'Pick one from the list above, or leave SUPERQA_MODEL empty for auto');
      else info(`Will use: ${model}${ai.model ? '' : ' (auto-picked)'}`);
      const llm = await createLlm({ ...ai, model });
      const { message, usage } = await llm.chat({
        messages: [{ role: 'user', content: 'Call the ping tool with word "ok".' }],
        tools: [{ type: 'function', function: { name: 'ping', description: 'Health check', parameters: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] } } }],
      });
      if (message.tool_calls?.[0]?.function?.name === 'ping') ok(`Tool calling works (${(usage.prompt_tokens || 0) + (usage.completion_tokens || 0)} tokens used)`);
      else bad('The model answered but did not call the tool', 'Pick a model that supports function calling');
    } catch (e) {
      bad(`AI check failed: ${e.message.split('\n')[0].slice(0, 300)}`, 'Check the API key, internet/proxy access, and model name');
    }
  }
}

console.log(problems ? `\n${problems} thing(s) to fix.\n` : '\nAll good.\n');
process.exit(problems ? 1 : 0);
