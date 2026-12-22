// SuperQA Embedded MCP App UI (ui://superqa/app.html)
// Two views: Bug Hunter Report + Module-wise Multi-Layer Test Case Manager.
// Eagerly persists all edits through app-only tools (Antigravity does not send teardown).
import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'SuperQA', version: '0.3.0' }, {});
const state = {
  view: 'cases',
  runs: [],
  run: null,
  libraries: [],
  library: null,
  drivers: [],
  layerFilter: 'all',
  moduleFilter: 'all',
  suiteFilter: 'all',
  search: '',
  libTab: 'cases',
  caseDecisions: {},
  shots: {}, // `${runId}/${file}` -> dataUri
  busy: false,
  toast: '',
  canMessage: false,
};

const root = document.getElementById('app');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showToast(msg, ms = 2800) {
  state.toast = msg;
  render();
  setTimeout(() => { if (state.toast === msg) { state.toast = ''; render(); } }, ms);
}

async function callApp(name, args = {}) {
  state.busy = true;
  render();
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res?.isError) {
      const txt = res.content?.map((c) => c.text).join('\n') || 'Action failed';
      showToast(`Error: ${txt}`, 4000);
      return null;
    }
    return res?.structuredContent ?? null;
  } catch (e) {
    showToast(`Error: ${e.message}`, 4000);
    return null;
  } finally {
    state.busy = false;
    render();
  }
}

async function loadShot(runId, file) {
  const key = `${runId}/${file}`;
  if (state.shots[key]) return;
  const data = await callApp('app_get_shot', { runId, file });
  if (data?.dataUri) {
    state.shots[key] = data.dataUri;
    render();
  }
}

async function refreshLibrary(slug) {
  const data = await callApp('app_load_library', slug ? { app: slug } : {});
  if (data) {
    state.libraries = data.libraries || [];
    state.library = data.library || null;
    state.drivers = data.drivers || [];
    render();
  }
}

async function refreshRun(runId) {
  const data = await callApp('app_load_run', runId ? { runId } : {});
  if (data) {
    state.runs = data.runs || [];
    state.run = data.run || null;
    state.caseDecisions = {};
    for (const tc of state.run?.cases || []) {
      state.caseDecisions[tc.id] = tc.decision || 'keep';
    }
    render();
  }
}

function sendPrompt(text) {
  if (!state.canMessage) return;
  app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }).catch(() => {});
}

function applyPayload(sc) {
  if (!sc || typeof sc !== 'object') return;
  if (sc.view) state.view = sc.view;
  if (Array.isArray(sc.runs)) state.runs = sc.runs;
  if (sc.run !== undefined) {
    state.run = sc.run;
    state.caseDecisions = {};
    for (const tc of sc.run?.cases || []) state.caseDecisions[tc.id] = tc.decision || 'keep';
  }
  if (Array.isArray(sc.libraries)) state.libraries = sc.libraries;
  if (sc.library !== undefined) state.library = sc.library;
  if (Array.isArray(sc.drivers)) state.drivers = sc.drivers;
  render();
}

function badge(text, cls = '') {
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}

function sevClass(sev) {
  return { blocker: 'sev-crit', critical: 'sev-crit', major: 'sev-major', minor: 'sev-minor', cosmetic: 'sev-cos' }[sev] || 'sev-minor';
}

function renderReport() {
  const run = state.run;
  const runOpts = state.runs.map((r) => `<option value="${esc(r.id)}" ${run?.id === r.id ? 'selected' : ''}>${esc(r.id)} · ${esc(r.status)} (${esc(r.layer || 'web')})</option>`).join('');
  if (!run) {
    return `<div class="empty"><h3>No runs yet</h3><p>Start a guarded test in chat with <code>vibe_start</code> to see the Bug Hunter Report here.</p></div>`;
  }
  const checks = run.checks || [];
  const bugs = run.bugs || [];
  const cases = run.cases || [];
  const passed = checks.filter((c) => c.status === 'pass').length;
  const failed = checks.filter((c) => c.status === 'fail').length;
  const sevOrder = { blocker: 0, critical: 1, major: 2, minor: 3, cosmetic: 4 };
  const sortedBugs = [...bugs].sort((a, b) => (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9));

  return `
    <div class="toolbar">
      <select id="runSelect" class="input">${runOpts}</select>
      ${badge(run.status?.toUpperCase(), run.status === 'passed' ? 'ok' : run.status === 'failed' ? 'err' : 'warn')}
      ${badge(`${run.layer || 'web'} / ${run.driver || 'playwright'}`, 'layer')}
      ${badge(`MODE ${String(run.mode || 'high').toUpperCase()}`, run.mode === 'max' ? 'sev-crit' : run.mode === 'low' ? 'sev-cos' : 'sev-minor')}
      ${run.rigor ? badge(`RIGOR ${run.rigor.score}/100 · ${run.rigor.grade}`, run.rigor.grade === 'DEEP' ? 'ok' : run.rigor.grade === 'SOLID' ? 'sev-minor' : 'warn') : ''}
      ${run.rigor?.stabilityGate ? badge(run.rigor.stabilityGate.verdict, run.rigor.stabilityGate.verdict.startsWith('READY') || run.rigor.stabilityGate.verdict === 'COMPLETE' ? 'ok' : 'warn') : ''}
      ${run.module ? badge(`module: ${run.module}`) : ''}
      <span class="spacer"></span>
      <button class="btn" data-act="refresh-run">Refresh</button>
    </div>

    <div class="card">
      <div class="title">${esc(run.goal)}</div>
      <div class="meta">${esc(run.url)} · env: ${esc(run.env)} · ${passed} pass / ${failed} fail / ${bugs.length} bugs / ${cases.length} suggestions</div>
      ${run.summary ? `<p class="summary">${esc(run.summary)}</p>` : ''}
      ${run.rigor?.advisory ? `<div class="kv" style="margin-top:6px;color:var(--warn)"><b>Rigor advisory:</b> ${esc(run.rigor.advisory)}</div>` : ''}
    </div>

    ${Array.isArray(run.huntCharter?.probes) && run.huntCharter.probes.length ? `<div class="section">
      <h4>Hunt Charter Coverage (${run.rigor?.testedProbes ?? 0}/${run.huntCharter.probes.length})</h4>
      <div class="driver-strip">${run.huntCharter.probes.map((p) => `<span class="pill ${p.status === 'bug_found' ? 'pill-on' : p.status === 'tested' || p.status === 'na' ? 'pill-opt' : 'pill-off'}" title="${esc(p.note || p.title)}">${esc(p.id)} · ${esc(p.status)}</span>`).join('')}</div>
    </div>` : ''}

    ${Array.isArray(run.passiveFindings) && run.passiveFindings.length ? `<div class="section">
      <h4>Passive Scanner Signals (${run.passiveFindings.length})</h4>
      ${run.passiveFindings.map((f) => `<div class="card"><div class="row">${badge(String(f.severity || 'minor').toUpperCase(), sevClass(f.severity))}${badge(f.category)}<strong>${esc(f.title)}</strong></div><div class="muted">${esc(f.detail)}</div></div>`).join('')}
    </div>` : ''}

    <div class="section">
      <h4>Bugs Found (${sortedBugs.length}) <span class="muted">— kept strictly separate from regression cases</span></h4>
      ${sortedBugs.length === 0 ? `<div class="muted">No defects logged in this run.</div>` : sortedBugs.map((b) => {
        const shotKey = b.shot ? `${run.id}/${b.shot}` : '';
        const imgUri = shotKey ? state.shots[shotKey] : '';
        return `<div class="card bug-card">
          <div class="row">
            ${badge(b.severity.toUpperCase(), sevClass(b.severity))}
            ${badge(b.layer || run.layer || 'web', 'layer')}
            ${b.evidenceLevel ? badge(b.evidenceLevel, b.evidenceLevel === 'confirmed' ? 'ok' : 'warn') : ''}
            <strong>${esc(b.title)}</strong>
            <span class="spacer"></span>
            <span class="muted">${esc(b.module)}</span>
          </div>
          <div class="kv"><b>Expected:</b> ${esc(b.expected)}</div>
          <div class="kv"><b>Actual:</b> ${esc(b.actual)}</div>
          ${b.evidence?.metrics ? `<pre class="metrics">${esc(JSON.stringify(b.evidence.metrics, null, 2))}</pre>` : ''}
          ${b.shot ? (imgUri ? `<img class="shot" src="${imgUri}" alt="evidence" />` : `<button class="btn btn-sm" data-act="load-shot" data-run="${esc(run.id)}" data-file="${esc(b.shot)}">Load screenshot</button>`) : ''}
        </div>`;
      }).join('')}
    </div>

    <div class="section">
      <h4>Checks (${checks.length})</h4>
      ${checks.length === 0 ? `<div class="muted">No checks recorded.</div>` : `<table class="tbl"><thead><tr><th>#</th><th>Check</th><th>Status</th><th>Actual</th><th>Shot</th></tr></thead><tbody>
        ${checks.map((c) => {
          const shotKey = c.shot ? `${run.id}/${c.shot}` : '';
          const imgUri = shotKey ? state.shots[shotKey] : '';
          return `<tr>
            <td>${c.n}</td>
            <td><strong>${esc(c.title)}</strong><div class="muted">${esc(c.expected)}</div></td>
            <td>${badge(c.status.toUpperCase(), c.status === 'pass' ? 'ok' : c.status === 'fail' ? 'err' : 'warn')}</td>
            <td>${esc(c.actual)}</td>
            <td>${c.shot ? (imgUri ? `<img class="shot-sm" src="${imgUri}" alt="check" />` : `<button class="btn btn-sm" data-act="load-shot" data-run="${esc(run.id)}" data-file="${esc(c.shot)}">View</button>`) : '-'}</td>
          </tr>`;
        }).join('')}
      </tbody></table>`}
    </div>

    ${cases.length ? `<div class="section">
      <div class="row">
        <h4>Suggested Regression Cases (${cases.length})</h4>
        <span class="spacer"></span>
        <button class="btn primary" data-act="save-run-decisions">Save decisions &amp; bugs to library</button>
      </div>
      ${cases.map((tc) => {
        const d = state.caseDecisions[tc.id] || 'keep';
        return `<div class="card">
          <div class="row">
            ${badge(tc.priority)}
            ${badge(tc.suite || tc.type)}
            ${badge(tc.layer || run.layer || 'web', 'layer')}
            <strong>${esc(tc.title)}</strong>
            <span class="spacer"></span>
            <button class="btn btn-sm ${d === 'keep' ? 'primary' : ''}" data-act="decide" data-id="${esc(tc.id)}" data-val="keep">Keep</button>
            <button class="btn btn-sm ${d === 'remove' ? 'danger' : ''}" data-act="decide" data-id="${esc(tc.id)}" data-val="remove">Remove</button>
          </div>
          <div class="muted">${esc((tc.steps || []).join(' → '))}</div>
        </div>`;
      }).join('')}
    </div>` : ''}
  `;
}

function renderCases() {
  const lib = state.library;
  const libOpts = state.libraries.map((l) => `<option value="${esc(l.slug)}" ${lib?.slug === l.slug ? 'selected' : ''}>${esc(l.slug)} (${l.cases}c / ${l.openBugs}b)</option>`).join('');
  const driverPills = state.drivers.length
    ? `<div class="driver-strip">${state.drivers.map((d) => `<span class="pill ${d.available ? (d.enabled ? 'pill-on' : 'pill-opt') : 'pill-off'}" title="${esc(d.statusNote)}">${esc(d.id)} · ${esc(d.layer)}</span>`).join('')}</div>`
    : '';

  if (!lib || !lib.slug) {
    return `${driverPills}<div class="empty"><h3>No test libraries yet</h3><p>Save a run result or add a case with <code>vibe_upsert_case</code> to populate your module-wise library.</p></div>`;
  }

  const layers = ['all', 'web', 'mobile', 'api', 'perf', 'db'];
  const modules = ['all', ...lib.modules.map((m) => m.id)];
  const suites = ['all', 'smoke', 'regression', 'edge'];
  const q = state.search.trim().toLowerCase();

  const filteredCases = lib.cases.filter((c) =>
    (state.layerFilter === 'all' || c.layer === state.layerFilter) &&
    (state.moduleFilter === 'all' || c.module === state.moduleFilter) &&
    (state.suiteFilter === 'all' || c.suite === state.suiteFilter) &&
    (!q || c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q)));

  const filteredBugs = lib.bugs.filter((b) =>
    (state.layerFilter === 'all' || b.layer === state.layerFilter) &&
    (state.moduleFilter === 'all' || b.module === state.moduleFilter) &&
    (!q || b.title.toLowerCase().includes(q) || b.id.toLowerCase().includes(q)));

  return `
    ${driverPills}
    <div class="toolbar">
      <select id="libSelect" class="input">${libOpts}</select>
      <button class="btn btn-sm ${state.libTab === 'cases' ? 'primary' : ''}" data-act="lib-tab" data-tab="cases">Regression Cases (${lib.cases.length})</button>
      <button class="btn btn-sm ${state.libTab === 'bugs' ? 'primary' : ''}" data-act="lib-tab" data-tab="bugs">Bugs (${lib.bugs.filter((b) => b.status === 'open').length} open)</button>
      <span class="spacer"></span>
      <button class="btn btn-sm" data-act="refresh-lib">Refresh</button>
    </div>

    <div class="filters">
      ${layers.map((l) => `<button class="chip ${state.layerFilter === l ? 'active' : ''}" data-act="filter-layer" data-val="${l}">${l.toUpperCase()}</button>`).join('')}
      <select id="modFilter" class="input">${modules.map((m) => `<option value="${esc(m)}" ${state.moduleFilter === m ? 'selected' : ''}>Module: ${esc(m)}</option>`).join('')}</select>
      ${state.libTab === 'cases' ? `<select id="suiteFilter" class="input">${suites.map((s) => `<option value="${esc(s)}" ${state.suiteFilter === s ? 'selected' : ''}>Suite: ${esc(s)}</option>`).join('')}</select>` : ''}
      <input id="searchBox" class="input" placeholder="Search id or title..." value="${esc(state.search)}" />
    </div>

    ${state.libTab === 'cases' ? (filteredCases.length === 0 ? `<div class="muted">No matching regression cases.</div>` : filteredCases.map((c) => `
      <div class="card">
        <div class="row">
          <strong>${esc(c.id)}</strong>
          ${badge(c.priority)}
          ${badge(c.suite)}
          ${badge(`${c.layer}/${c.driver}`, 'layer')}
          ${badge(c.status, c.status === 'automated' ? 'ok' : c.status === 'broken' ? 'err' : '')}
          <span class="spacer"></span>
          <span class="muted">${esc(c.module)}</span>
        </div>
        <div class="title-sm">${esc(c.title)}</div>
        <div class="muted">${esc(c.expected)}</div>
        <div class="row actions">
          ${c.scriptPath ? `<button class="btn btn-sm" data-act="open-file" data-path="${esc(c.scriptPath)}">${esc(c.scriptPath)}</button>` : ''}
          ${state.canMessage ? `<button class="btn btn-sm" data-act="hunt-module" data-mod="${esc(c.module)}" data-layer="${esc(c.layer)}">Hunt module</button>` : ''}
          ${state.canMessage ? `<button class="btn btn-sm" data-act="gen-script" data-id="${esc(c.id)}" data-driver="${esc(c.driver)}">Generate script</button>` : ''}
          <span class="spacer"></span>
          <button class="btn btn-sm danger" data-act="del-case" data-id="${esc(c.id)}">Remove</button>
        </div>
      </div>
    `).join('')) : (filteredBugs.length === 0 ? `<div class="muted">No matching bugs.</div>` : filteredBugs.map((b) => `
      <div class="card bug-card">
        <div class="row">
          <strong>${esc(b.id)}</strong>
          ${badge(b.severity.toUpperCase(), sevClass(b.severity))}
          ${badge(`${b.layer}/${b.sourceDriver || ''}`, 'layer')}
          ${badge(b.status, b.status === 'fixed' ? 'ok' : b.status === 'open' ? 'warn' : '')}
          ${b.promotedCaseId ? badge(`→ ${b.promotedCaseId}`, 'ok') : ''}
          <span class="spacer"></span>
          <span class="muted">${esc(b.module)}</span>
        </div>
        <div class="title-sm">${esc(b.title)}</div>
        <div class="kv"><b>Expected:</b> ${esc(b.expected)} · <b>Actual:</b> ${esc(b.actual)}</div>
        <div class="row actions">
          <select class="input bug-status" data-bug="${esc(b.id)}">
            ${['open', 'fixed', 'wontfix', 'duplicate'].map((st) => `<option value="${st}" ${b.status === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
          ${!b.promotedCaseId ? `<button class="btn btn-sm primary" data-act="promote-bug" data-bug="${esc(b.id)}">Promote to regression</button>` : ''}
          ${state.canMessage ? `<button class="btn btn-sm" data-act="retest-bug" data-bug="${esc(b.id)}" data-title="${esc(b.title)}">Re-test bug</button>` : ''}
        </div>
      </div>
    `).join(''))}
  `;
}

function render() {
  root.innerHTML = `
    <header class="hdr">
      <div class="brand">SuperQA <span class="muted">MCP-First</span></div>
      <nav class="tabs">
        <button class="tab ${state.view === 'report' ? 'active' : ''}" data-act="switch-view" data-view="report">Bug Hunter Report</button>
        <button class="tab ${state.view === 'cases' ? 'active' : ''}" data-act="switch-view" data-view="cases">Test Case Manager</button>
      </nav>
      <span class="spacer"></span>
      ${state.busy ? `<span class="muted">syncing…</span>` : ''}
    </header>
    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ''}
    <main class="main">${state.view === 'report' ? renderReport() : renderCases()}</main>
  `;
  bindEvents();
}

function bindEvents() {
  root.querySelectorAll('[data-act]').forEach((el) => {
    el.addEventListener('click', async () => {
      const act = el.dataset.act;
      if (act === 'switch-view') {
        state.view = el.dataset.view;
        render();
        if (state.view === 'report' && !state.run) await refreshRun();
        if (state.view === 'cases' && !state.library) await refreshLibrary();
      } else if (act === 'refresh-run') await refreshRun(state.run?.id);
      else if (act === 'refresh-lib') await refreshLibrary(state.library?.slug);
      else if (act === 'load-shot') await loadShot(el.dataset.run, el.dataset.file);
      else if (act === 'decide') { state.caseDecisions[el.dataset.id] = el.dataset.val; render(); }
      else if (act === 'save-run-decisions') {
        const res = await callApp('app_bulk_decide_run', { runId: state.run.id, caseDecisions: state.caseDecisions, saveBugs: true });
        if (res) showToast(`Saved ${res.added} case(s) & ${res.bugsAdded} bug(s) to ${res.slug}.`);
      } else if (act === 'lib-tab') { state.libTab = el.dataset.tab; render(); }
      else if (act === 'filter-layer') { state.layerFilter = el.dataset.val; render(); }
      else if (act === 'del-case') {
        const res = await callApp('app_delete_case', { app: state.library.slug, caseId: el.dataset.id });
        if (res) { showToast(`Removed ${el.dataset.id}`); await refreshLibrary(state.library.slug); }
      } else if (act === 'promote-bug') {
        const res = await callApp('app_promote_bug', { app: state.library.slug, bugId: el.dataset.bug });
        if (res) { showToast(`Promoted ${el.dataset.bug} → ${res.case?.id}`); await refreshLibrary(state.library.slug); }
      } else if (act === 'hunt-module') {
        sendPrompt(`Use SuperQA vibe_start to hunt bugs in module "${el.dataset.mod}" of ${state.library.app} using driver "${el.dataset.layer === 'mobile' ? 'appium' : el.dataset.layer === 'perf' ? 'jmeter' : el.dataset.layer === 'db' ? 'dbhub' : 'playwright'}".`);
      } else if (act === 'gen-script') {
        sendPrompt(`Automate SuperQA test case ${el.dataset.id} from ${state.library.slug} using driver "${el.dataset.driver}". Explore first via vibe_* tools, write the script using getSecret(), and verify with vibe_run_script.`);
      } else if (act === 'retest-bug') {
        sendPrompt(`Re-test SuperQA bug ${el.dataset.bug} ("${el.dataset.title}") on ${state.library.app} and update its status with vibe_update_bug.`);
      } else if (act === 'open-file') {
        try {
          await app.request({ method: 'com.google.antigravity/toggle-aux-pane', params: { tabType: 'fileView', uri: `file:///${el.dataset.path}` } });
        } catch {
          showToast(`Script path: ${el.dataset.path}`);
        }
      }
    });
  });

  root.querySelector('#runSelect')?.addEventListener('change', (e) => refreshRun(e.target.value));
  root.querySelector('#libSelect')?.addEventListener('change', (e) => refreshLibrary(e.target.value));
  root.querySelector('#modFilter')?.addEventListener('change', (e) => { state.moduleFilter = e.target.value; render(); });
  root.querySelector('#suiteFilter')?.addEventListener('change', (e) => { state.suiteFilter = e.target.value; render(); });
  root.querySelector('#searchBox')?.addEventListener('input', (e) => { state.search = e.target.value; render(); });
  root.querySelectorAll('.bug-status').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const res = await callApp('app_update_bug', { app: state.library.slug, bugId: sel.dataset.bug, patch: { status: sel.value } });
      if (res) { showToast(`Updated ${sel.dataset.bug} → ${sel.value}`); await refreshLibrary(state.library.slug); }
    });
  });
}

// Register handlers BEFORE connect() so no host notification is missed.
app.ontoolinput = () => { render(); };
app.ontoolresult = (result) => { applyPayload(result?.structuredContent); };
app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

render();
(async () => {
  try {
    await app.connect();
    const caps = app.getHostCapabilities();
    state.canMessage = !!caps?.message;
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    render();
  } catch (e) {
    showToast(`Connection error: ${e.message}`, 5000);
  }
})();
