// Bundles app/mcp-app/src/app.js + inline CSS into a single self-contained HTML file
// (app/mcp-app/dist/app.html) that obeys the strict MCP App default CSP (no external fetches).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, 'src', 'app.js');
const OUT_DIR = path.join(HERE, 'dist');
const OUT_HTML = path.join(OUT_DIR, 'app.html');

let esbuild;
try {
  ({ default: esbuild } = await import('esbuild'));
} catch {
  if (fs.existsSync(OUT_HTML)) {
    console.log(`esbuild not installed; reusing prebuilt ${OUT_HTML}`);
    process.exit(0);
  }
  console.error('esbuild is required to build mcp-app/dist/app.html. Run: npm install');
  process.exit(1);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const built = await esbuild.build({
  entryPoints: [ENTRY],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  write: false,
});

const js = built.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

const css = `
  :root {
    --bg: var(--color-background-primary, #f7f8fa);
    --bg2: var(--color-background-secondary, #ffffff);
    --fg: var(--color-text-primary, #171923);
    --muted: var(--color-text-secondary, #5a6475);
    --bd: var(--color-border-primary, #dde2ea);
    --accent: #2563eb;
    --ok: #15803d;
    --err: #b91c1c;
    --warn: #b45309;
    --font: var(--font-sans, system-ui, -apple-system, Segoe UI, sans-serif);
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: var(--font); font-size: 13px; background: var(--bg); color: var(--fg); line-height: 1.4; }
  .hdr { display: flex; align-items: center; gap: 10px; padding: 10px 14px; background: var(--bg2); border-bottom: 1px solid var(--bd); position: sticky; top: 0; z-index: 5; }
  .brand { font-weight: 700; font-size: 14px; }
  .tabs { display: flex; gap: 4px; }
  .tab { border: 1px solid transparent; background: transparent; color: var(--muted); padding: 5px 10px; border-radius: 6px; cursor: pointer; font: inherit; font-weight: 500; }
  .tab.active { background: var(--accent); color: #fff; }
  .main { padding: 12px 14px; max-width: 1100px; margin: 0 auto; }
  .spacer { flex: 1; }
  .muted { color: var(--muted); font-size: 12px; }
  .toolbar, .filters, .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  .actions { margin-top: 8px; margin-bottom: 0; }
  .input { font: inherit; padding: 5px 8px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg2); color: var(--fg); }
  .btn { font: inherit; padding: 5px 10px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg2); color: var(--fg); cursor: pointer; }
  .btn-sm { padding: 3px 8px; font-size: 12px; }
  .btn.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
  .btn.danger { color: var(--err); border-color: rgba(185,28,28,.35); }
  .chip { font: inherit; font-size: 11px; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--bd); background: var(--bg2); color: var(--fg); cursor: pointer; }
  .chip.active { background: var(--accent); color: #fff; border-color: var(--accent); }
  .driver-strip { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 10px; }
  .pill { font-size: 11px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--bd); }
  .pill-on { background: rgba(21,128,61,.12); color: var(--ok); border-color: rgba(21,128,61,.3); }
  .pill-opt { background: rgba(37,99,235,.08); color: var(--accent); border-color: rgba(37,99,235,.25); }
  .pill-off { opacity: .6; color: var(--muted); }
  .card { background: var(--bg2); border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; }
  .bug-card { border-left: 3px solid var(--warn); }
  .title { font-weight: 600; font-size: 14px; margin-bottom: 4px; }
  .title-sm { font-weight: 600; margin: 2px 0; }
  .meta, .kv { font-size: 12px; color: var(--muted); }
  .summary { margin: 8px 0 0; }
  .section { margin-top: 14px; }
  .section h4 { margin: 0 0 8px; font-size: 13px; }
  .badge { font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px; border: 1px solid var(--bd); background: var(--bg); color: var(--fg); letter-spacing: .02em; }
  .badge.ok { color: var(--ok); border-color: rgba(21,128,61,.35); background: rgba(21,128,61,.1); }
  .badge.err, .badge.sev-crit { color: var(--err); border-color: rgba(185,28,28,.35); background: rgba(185,28,28,.1); }
  .badge.warn, .badge.sev-major { color: var(--warn); border-color: rgba(180,83,9,.35); background: rgba(180,83,9,.1); }
  .badge.sev-minor { color: var(--accent); border-color: rgba(37,99,235,.3); background: rgba(37,99,235,.08); }
  .badge.sev-cos { color: var(--muted); }
  .badge.layer { background: rgba(99,102,241,.1); color: #4338ca; border-color: rgba(99,102,241,.3); }
  .tbl { width: 100%; border-collapse: collapse; background: var(--bg2); border: 1px solid var(--bd); border-radius: 8px; overflow: hidden; }
  .tbl th, .tbl td { text-align: left; padding: 7px 9px; border-bottom: 1px solid var(--bd); vertical-align: top; }
  .shot { max-width: 100%; max-height: 280px; border-radius: 6px; margin-top: 6px; border: 1px solid var(--bd); }
  .shot-sm { max-width: 100px; max-height: 60px; border-radius: 4px; border: 1px solid var(--bd); }
  .metrics { background: var(--bg); padding: 6px 8px; border-radius: 6px; font-size: 11px; overflow: auto; }
  .toast { position: fixed; right: 14px; bottom: 14px; background: #171923; color: #fff; padding: 8px 12px; border-radius: 6px; font-size: 12px; z-index: 20; }
  .empty { text-align: center; padding: 28px 16px; color: var(--muted); }
`;

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SuperQA</title>
  <style>${css}</style>
</head>
<body>
  <div id="app"></div>
  <script>${js}</script>
</body>
</html>`;

fs.writeFileSync(OUT_HTML, html, 'utf8');
console.log(`Built ${OUT_HTML} (${Buffer.byteLength(html, 'utf8')} bytes)`);
