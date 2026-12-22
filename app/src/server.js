// SuperQA local server: the web UI, the practice demo app, and the run API.
// Listens on 127.0.0.1 only. POST calls need the X-SuperQA header, so web pages the
// AI visits during a test cannot start or control runs (no cross-site requests).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_ROOT, loadConfig, publicConfig } from './config.js';
import { startVibeRun } from './vibe-agent.js';
import { closeOrphanRuns, isRunId, listRuns, loadRun, runDir, saveCases, saveRun } from './runs.js';
import { forgetLogins, loginName, savedLoginNames } from './logins.js';
import { goalLogins } from './session.js';

const UI_DIR = path.join(APP_ROOT, 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml' };

// chatBridge (optional): given by mcp-server.js when SuperQA runs inside an AI chat app.
//   status() -> { label, state: 'listening' | 'busy' | 'idle' }
//   enqueue(input, onUpdate) -> run controller (same shape as startVibeRun's)
export function startServer({ port, quiet = false, chatBridge = null } = {}) {
  const cfg = loadConfig();
  port = port || cfg.port;
  let active = null; // one run at a time: one browser, one AI conversation
  const listeners = new Map(); // runId -> Set(res)
  const remote = new Map(); // runId -> port of the other SuperQA screen whose chat runs it

  // Every AI chat app that uses SuperQA opens its own screen (4317, 4318, ...). Each screen also
  // lists the chats of the others, so any one screen can hand a test to any listening chat.
  let siblings = { at: 0, list: [] };
  async function siblingChats() {
    if (Date.now() - siblings.at < 2500) return siblings.list;
    const ports = [];
    for (let p = cfg.port; p < cfg.port + 10; p++) if (p !== port) ports.push(p);
    const found = await Promise.all(ports.map(async (p) => {
      try {
        const r = await fetch(`http://127.0.0.1:${p}/api/status?local=1`, { signal: AbortSignal.timeout(600) });
        const s = r.ok ? await r.json() : null;
        const chat = Array.isArray(s?.brains) && s.brains.find((b) => b.id === 'chat');
        return chat ? { ...chat, id: `chat@${p}`, port: p, label: `${chat.label} · screen ${p}` } : null;
      } catch { return null; }
    }));
    siblings = { at: Date.now(), list: found.filter(Boolean) };
    return siblings.list;
  }
  const forward = async (p, apiPath, body) => {
    const r = await fetch(`http://127.0.0.1:${p}${apiPath}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SuperQA': '1' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(10000),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };

  const broadcast = (run) => {
    const set = listeners.get(run.id);
    if (!set) return;
    const data = `event: run\ndata: ${JSON.stringify(run)}\n\n`;
    for (const res of set) res.write(data);
  };

  const server = http.createServer(async (req, res) => {
    try {
      const host = (req.headers.host || '').toLowerCase();
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, 'Forbidden host');
      const url = new URL(req.url, `http://${host}`);
      const parts = url.pathname.split('/').filter(Boolean);

      if (req.method === 'POST') {
        if (req.headers['x-superqa'] !== '1') return send(res, 403, 'Missing X-SuperQA header');
      } else if (req.method !== 'GET') {
        return send(res, 405, 'Method not allowed');
      }

      // ---- pages and files ----
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return file(res, path.join(UI_DIR, 'index.html'));
      if (req.method === 'GET' && parts[0] === 'ui') return file(res, safeJoin(UI_DIR, parts.slice(1)));
      if (req.method === 'GET' && parts[0] === 'demo') return file(res, safeJoin(path.join(UI_DIR, 'demo'), parts.slice(1).length ? parts.slice(1) : ['index.html']));
      if (req.method === 'GET' && parts[0] === 'runs' && isRunId(parts[1])) {
        if (parts[2] === 'shots' && /^[\w.-]+\.(jpeg|png)$/.test(parts[3] || '')) return file(res, path.join(runDir(parts[1]), 'shots', parts[3]));
        if (parts[2] === 'report.md') return file(res, path.join(runDir(parts[1]), 'report.md'));
        return send(res, 404, 'Not found');
      }

      // ---- API ----
      if (parts[0] !== 'api') return send(res, 404, 'Not found');

      // Saved logins: the screen only ever gets the names, never the values.
      if (parts[1] === 'logins') {
        if (req.method === 'GET' && parts.length === 2) {
          const target = url.searchParams.get('url') || '';
          const origin = /^https?:\/\//i.test(target) ? safeOrigin(target) : '';
          return json(res, 200, { origin, names: origin ? savedLoginNames(target) : [] });
        }
        if (req.method === 'POST' && parts[2] === 'forget' && parts.length === 3) {
          const body = await readJson(req);
          const target = String(body.url || '');
          if (!safeOrigin(target)) return json(res, 400, { error: 'Enter the website address first.' });
          forgetLogins(target, body.name ? String(body.name) : undefined);
          return json(res, 200, { names: savedLoginNames(target) });
        }
        return json(res, 404, { error: 'Unknown API route' });
      }

      // Before a run: move passwords/PINs from the goal to the Logins box, and say which logins are missing.
      if (parts[1] === 'goal-logins' && req.method === 'POST' && parts.length === 2) {
        const body = await readJson(req);
        const have = Array.isArray(body.have) ? body.have.map((n) => loginName(n)).filter(Boolean) : [];
        return json(res, 200, goalLogins(cfg, body.goal, String(body.url || ''), have));
      }

      const route = `${req.method} /${parts.slice(1, 2).join('/')}${parts[2] ? '/:id' : ''}${parts[3] ? `/${parts[3]}` : ''}`;
      const id = parts[2];
      if (id && !isRunId(id)) return json(res, 400, { error: 'Bad run id' });

      switch (route) {
        case 'GET /status': {
          const pc = publicConfig(loadConfig());
          const brains = [];
          if (chatBridge) brains.push({ id: 'chat', ...chatBridge.status() });
          if (url.searchParams.get('local') !== '1') brains.push(...await siblingChats());
          brains.push({ id: 'api', label: `${pc.ai.label} API`, state: pc.ai.keyPresent ? 'ready' : 'no-key', keyEnv: pc.ai.keyEnv });
          return json(res, 200, { ...pc, brains, activeRun: active?.run.endedAt ? null : active?.run.id || null });
        }
        case 'GET /runs':
          closeOrphanRuns(cfg.limits.maxMinutes);
          return json(res, 200, listRuns(25));
        case 'POST /runs': {
          if (active && !active.run.endedAt) return json(res, 409, { error: 'A test is already running. Stop it first.' });
          const body = await readJson(req);
          const other = /^chat@(\d{4,5})$/.exec(String(body.brain || ''));
          if (other) {
            const p = Number(other[1]);
            if (!(await siblingChats()).some((s) => s.port === p)) return json(res, 400, { error: 'That AI chat is not connected any more. Pick another one under Options.' });
            const r = await forward(p, '/api/runs', { ...body, brain: 'chat' });
            if (r.status === 201 && r.data.id) remote.set(r.data.id, p);
            return json(res, r.status, r.data);
          }
          let ctl;
          try {
            if (body.brain === 'chat') {
              if (!chatBridge) throw new Error('No AI chat is connected. Open this folder in Antigravity or Claude Code and say "start SuperQA".');
              ctl = chatBridge.enqueue(body, broadcast);
            } else {
              ctl = startVibeRun(loadConfig(), body, { onUpdate: broadcast, interactive: true, log: quiet ? () => {} : console.log });
            }
          } catch (e) {
            return json(res, 400, { error: e.message });
          }
          active = ctl;
          ctl.run.screenPort = port; // other screens send Stop / Allow for this run here
          ctl.done.catch(() => {});
          return json(res, 201, { id: ctl.run.id });
        }
        case 'GET /runs/:id': {
          const run = active?.run.id === id ? active.run : loadRun(id);
          return run ? json(res, 200, run) : json(res, 404, { error: 'No such run' });
        }
        case 'GET /runs/:id/events': {
          const run = active?.run.id === id ? active.run : loadRun(id);
          if (!run) return json(res, 404, { error: 'No such run' });
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
          res.write(`event: run\ndata: ${JSON.stringify(run)}\n\n`);
          if (!listeners.has(id)) listeners.set(id, new Set());
          listeners.get(id).add(res);
          const ping = setInterval(() => res.write(': ping\n\n'), 20000);
          // A run driven by another process (the MCP server, for Claude Code / Grok Build):
          // follow its run.json on disk so the screen still updates live.
          let follow = null;
          if (active?.run.id !== id && !run.endedAt) {
            const file = path.join(runDir(id), 'run.json');
            let last = 0;
            follow = setInterval(() => {
              try {
                const m = fs.statSync(file).mtimeMs;
                if (m === last) return;
                last = m;
                const fresh = loadRun(id);
                res.write(`event: run\ndata: ${JSON.stringify(fresh)}\n\n`);
                if (fresh.endedAt) clearInterval(follow);
              } catch { /* file being replaced; try again next tick */ }
            }, 700);
          }
          req.on('close', () => { clearInterval(ping); clearInterval(follow); listeners.get(id)?.delete(res); });
          return;
        }
        case 'POST /runs/:id/stop':
        case 'POST /runs/:id/pause':
        case 'POST /runs/:id/resume':
        case 'POST /runs/:id/reply': {
          const action = parts[3];
          const body = action === 'reply' ? await readJson(req) : {};
          if (active?.run.id !== id || active.run.endedAt) {
            // A run of another SuperQA screen's chat: pass the button press on to that screen.
            const p = remote.get(id) || loadRun(id)?.screenPort;
            if (p && p !== port) {
              const r = await forward(p, `/api/runs/${id}/${action}`, body).catch(() => ({ status: 502, data: { error: 'The SuperQA screen running this test is closed.' } }));
              return json(res, r.status, r.data);
            }
            return json(res, 409, { error: 'This run is not active.' });
          }
          if (action === 'reply') {
            const { answer } = body;
            if (!active.reply(String(answer ?? ''))) return json(res, 409, { error: 'Nothing is waiting for an answer.' });
          } else {
            active[action]();
          }
          return json(res, 200, { ok: true });
        }
        case 'POST /runs/:id/cases': {
          const run = loadRun(id);
          if (!run || !run.endedAt) return json(res, 409, { error: 'Finish the run first.' });
          const { decisions } = await readJson(req);
          const result = saveCases(run, decisions || {});
          saveRun(run);
          return json(res, 200, result);
        }
        default:
          return json(res, 404, { error: 'Unknown API route' });
      }
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: e.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      if (!quiet) console.log(`\n  SuperQA is running:  http://127.0.0.1:${port}\n  AI: ${cfg.ai.label}${cfg.ai.model ? ` (${cfg.ai.model})` : ''}${cfg.ai.keyEnv && !cfg.ai.apiKey ? `  -  no ${cfg.ai.keyEnv} yet, see .env.example` : ''}\n  Press Ctrl+C to stop.\n`);
      resolve({
        server, port, broadcast,
        stopActive: () => active?.stop(),
        // Let the screen control a run started elsewhere (a test the AI chat started itself).
        attach(ctl) {
          if (active && !active.run.endedAt) return false;
          active = ctl;
          ctl.run.screenPort = port;
          return true;
        },
      });
    });
  });
}

function safeOrigin(u) {
  try { const o = new URL(u); return /^https?:$/.test(o.protocol) ? o.origin : ''; } catch { return ''; }
}

function safeJoin(base, parts) {
  const p = path.resolve(base, ...parts.map(decodeURIComponent));
  if (!p.startsWith(base + path.sep) && p !== base) throw Object.assign(new Error('Bad path'), { status: 400 });
  return p;
}

function file(res, p) {
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return send(res, 404, 'Not found');
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(p).pipe(res);
}

function send(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 100000) { reject(new Error('Request too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Invalid JSON')); } });
  });
}

// Run directly: `npm start`
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { stopActive } = await startServer();
  process.on('SIGINT', () => { stopActive(); setTimeout(() => process.exit(0), 1500); });
}
