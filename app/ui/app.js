// SuperQA vibe test screen. Plain JS, no build step.
// All page/AI text is inserted with textContent (never as HTML).
const $ = (id) => document.getElementById(id);
const api = async (path, opts = {}) => {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'X-SuperQA': '1', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
};
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return n;
};

const EXAMPLES = [
  ['Wrong password', 'Sign in with a wrong password and check that a clear error appears and I stay on the sign-in page.'],
  ['Explore this page', 'Explore this page like a new user. Try the main buttons and forms, and report anything broken, confusing or slow.'],
  ['Cart total', 'Sign in with {{secret:DEMO_USER}} / {{secret:DEMO_PASS}}, then check that the cart total equals the sum of the item prices.'],
];
const STATUS = {
  queued: ['grey', 'Waiting for the AI chat to pick it up…', true],
  starting: ['grey', 'Starting the browser and the AI…', true],
  running: ['green', 'Running', true],
  paused: ['amber', 'Paused: you have control of the browser', false],
  waiting: ['amber', 'Waiting for you', true],
  passed: ['green', 'Passed', false],
  failed: ['red', 'Failed', false],
  partial: ['amber', 'Partly done', false],
  incomplete: ['amber', 'No checks recorded', false],
  stopped: ['grey', 'Stopped', false],
  error: ['red', 'Error', false],
};

let status = null;
let current = null; // run being shown
let source = null; // EventSource
let decisions = {};

// ---------- setup ----------
for (const [label, text] of EXAMPLES) {
  $('chips').append(el('button', { class: 'chip', type: 'button', text: label, onclick: () => { $('goal').value = text; $('goal').focus(); } }));
}
const prodBlocked = () => $('env').value === 'prod' && !status?.allowProdVibe;
$('env').addEventListener('change', () => {
  const prod = $('env').value === 'prod';
  $('prod-note').classList.toggle('hidden', !prod);
  $('prod-note').textContent = prodBlocked()
    ? 'Vibe testing is off for Production. Use Dev or Staging.'
    : 'Production: read-only checks. SuperQA will never click pay, order, transfer or delete buttons here.';
  if (!current || current.endedAt) $('start').disabled = prodBlocked();
});
$('app').addEventListener('change', () => {
  const opt = $('app').selectedOptions[0];
  $('url').value = opt.dataset.url || '';
  if (opt.dataset.env) { $('env').value = opt.dataset.env; $('env').dispatchEvent(new Event('change')); }
  if (!opt.dataset.url) $('url').focus();
  // Logins typed for one app are never sent to another.
  $('login-rows').replaceChildren();
  $('goal-note').classList.add('hidden');
  syncLoginBox();
  refreshSavedLogins().then(tidyGoal);
});

// ---------- logins (hidden from the AI) ----------
// Values go only to SuperQA on this PC. The AI sees {{secret:PASSWORD}} and SuperQA types the real value.
const LOGIN_KINDS = ['Password', 'MPIN', 'OTP', 'T-PIN', 'User ID'];
// Same naming as the server (logins.js): "T-PIN" -> TPIN, "Password 2" -> PASSWORD_2.
const loginKey = (s) => String(s || '').trim().toUpperCase().replace(/^T-PIN$/, 'TPIN').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const loginLabel = (key) => ({ PASSWORD: 'Password', TPIN: 'T-PIN', USER_ID: 'User ID' })[key] || (/^PASSWORD_\d+$/.test(key) ? `Password ${key.slice(9)}` : key);
const loginRows = () => [...$('login-rows').children].map((row) => {
  const [name, value] = row.querySelectorAll('input');
  return { name: name.value.trim(), value: value.value };
});
// Put a value in the row with that name (or a new row). need: the test uses it and it is still empty.
function setLoginRow(key, value, { need = false } = {}) {
  let row = [...$('login-rows').children].find((r) => loginKey(r.querySelector('input').value) === key);
  if (!row) row = addLoginRow(loginLabel(key), { focus: false });
  const valueIn = row.querySelectorAll('input')[1];
  if (value) valueIn.value = value;
  row.classList.toggle('need', need && !valueIn.value);
  if (need && !valueIn.value) valueIn.placeholder = 'Needed for this test';
}
function addLoginRow(name, { focus = true } = {}) {
  const used = loginRows().map((r) => r.name.toLowerCase());
  const nameIn = el('input', { type: 'text', list: 'login-kinds', value: typeof name === 'string' ? name : LOGIN_KINDS.find((k) => !used.includes(k.toLowerCase())) || '', placeholder: 'Name', 'aria-label': 'Login name', autocomplete: 'off', spellcheck: 'false' });
  const valueIn = el('input', { type: 'password', placeholder: 'Value', 'aria-label': 'Login value', autocomplete: 'new-password', spellcheck: 'false' });
  const show = el('button', { type: 'button', class: 'btn mini', text: 'Show', title: 'Show or hide the value', onclick: () => {
    const hidden = valueIn.type === 'password';
    valueIn.type = hidden ? 'text' : 'password';
    show.textContent = hidden ? 'Hide' : 'Show';
  } });
  const row = el('div', { class: 'login-row' }, nameIn, valueIn, show,
    el('button', { type: 'button', class: 'btn mini', text: '×', title: 'Remove this login', 'aria-label': 'Remove this login', onclick: () => { row.remove(); syncLoginBox(); } }));
  valueIn.addEventListener('input', () => row.classList.remove('need'));
  $('login-rows').append(row);
  syncLoginBox();
  if (focus) valueIn.focus();
  return row;
}
function syncLoginBox() {
  const any = $('login-rows').children.length > 0;
  $('remember-row').classList.toggle('hidden', !any);
  $('logins-empty').classList.toggle('hidden', any);
}
$('add-login').addEventListener('click', () => addLoginRow());

// Passwords/PINs typed in the goal move into the Logins box (the goal keeps a {{secret:…}} placeholder),
// so "Run again" and edits keep working. Logins the goal needs but SuperQA does not have get an empty row.
async function tidyGoal() {
  const goal = $('goal').value;
  if (!goal.trim()) return;
  const have = loginRows().filter((r) => r.value).map((r) => r.name);
  let r;
  try { r = await api('/api/goal-logins', { method: 'POST', body: { goal, url: $('url').value.trim(), have } }); } catch { return; }
  if (r.logins.length && $('goal').value === goal) {
    $('goal').value = r.goal;
    for (const l of r.logins) setLoginRow(l.name, l.value);
    const what = r.logins.map((l) => loginLabel(l.name).replace(/^Password( \d+)?$/, 'password')).filter((v, i, a) => a.indexOf(v) === i);
    $('goal-note').textContent = `Moved the ${what.join(' and ')} from your goal into Logins. The AI only sees {{secret:…}}.`;
    $('goal-note').classList.remove('hidden');
  }
  for (const n of r.needs) setLoginRow(n, '', { need: true });
}
$('goal').addEventListener('change', tidyGoal);

let savedTimer = null;
async function refreshSavedLogins() {
  const url = $('url').value.trim();
  const p = $('saved-logins');
  let data = { origin: '', names: [] };
  if (/^https?:\/\/\S+/i.test(url)) { try { data = await api(`/api/logins?url=${encodeURIComponent(url)}`); } catch { /* keep empty */ } }
  p.classList.toggle('hidden', !data.names.length);
  if (!data.names.length) { p.replaceChildren(); return; }
  p.replaceChildren('Saved on this PC for ', el('b', { text: new URL(data.origin).host }), `: ${data.names.join(', ')}. Used automatically. `,
    el('button', { type: 'button', class: 'link', text: 'Forget', title: 'Delete the logins saved for this website', onclick: async () => {
      await api('/api/logins/forget', { method: 'POST', body: { url } }).catch((e) => alert(e.message));
      refreshSavedLogins();
    } }));
}
$('url').addEventListener('input', () => { clearTimeout(savedTimer); savedTimer = setTimeout(() => refreshSavedLogins().then(tidyGoal), 400); });

async function loadStatus() {
  status = await api('/api/status');
  renderBrains();
  setInterval(refreshBrains, 3000);
  $('app').replaceChildren(
    ...status.apps.map((a) => el('option', { 'data-url': a.url, 'data-env': a.env, text: a.name })),
    el('option', { 'data-url': '', text: 'Another website (type the address)' }),
  );
  $('app').dispatchEvent(new Event('change'));
  if (status.activeRun) attach(status.activeRun);
  else if (location.hash.startsWith('#run=')) attach(location.hash.slice(5));
}

// ---------- which AI runs the test ----------
const BRAIN_STATE = {
  listening: ['green', 'connected, listening'],
  busy: ['amber', 'busy with a test'],
  idle: ['amber', 'not listening'],
  ready: ['green', 'ready'],
  'no-key': ['grey', 'no API key'],
};
const isChat = (b) => b && b.id.startsWith('chat'); // 'chat' (this screen's) or 'chat@4318' (another screen's)
let brainChosen = false; // the person picked one: keep it; otherwise follow the best one available
function bestBrain(brains) {
  return brains.find((b) => isChat(b) && b.state === 'listening')
    || brains.find((b) => b.id === 'api' && b.state === 'ready')
    || brains.find((b) => b.id === 'chat') || brains.find(isChat) || brains[0];
}
function renderBrains() {
  const brains = status.brains || [];
  const sel = $('brain');
  const keep = sel.value;
  sel.replaceChildren(...brains.map((b) => el('option', { value: b.id, text: `${b.label} (${BRAIN_STATE[b.state]?.[1] || b.state})` })));
  sel.value = brainChosen && brains.some((b) => b.id === keep) ? keep : bestBrain(brains)?.id || '';
  const apiB = brains.find((b) => b.id === 'api');
  $('ai-status').replaceChildren(...brains.map((b) => el('div', { class: 'ai-status' }, el('span', { class: `dot ${BRAIN_STATE[b.state]?.[0] || 'grey'}` }), `${b.label}: ${BRAIN_STATE[b.state]?.[1] || b.state}`)));
  renderBrainHint();
  const usable = brains.some(isChat) || apiB?.state === 'ready';
  $('key-warning').classList.toggle('hidden', !!usable);
  if (!usable) $('key-warning').textContent = `No AI is connected yet. Either open this folder in Antigravity or Claude Code and say “start SuperQA”, or add ${apiB?.keyEnv || 'an API key'} to app/.env.`;
}
// Only say something when the chosen AI cannot run the test right away.
function renderBrainHint() {
  const b = (status?.brains || []).find((x) => x.id === $('brain').value);
  const h = $('brain-hint');
  h.replaceChildren();
  renderOptionsSummary();
  if (!b) return;
  if (isChat(b)) {
    if (b.state === 'busy') h.append(`${b.label} is busy with a test. Start yours when it finishes, or pick another AI under Options.`);
    else if (b.state !== 'listening') h.append('In your ', el('b', { text: b.label.replace(/ · screen \d+$/, '') }), ', say ', el('b', { text: '“start SuperQA”' }), '. Tests you start here wait until it listens.');
  } else if (b.state !== 'ready') {
    h.append(`Add ${b.keyEnv} to app/.env to use this.`);
  }
}
function renderOptionsSummary() {
  const opt = (id) => $(id).selectedOptions[0]?.textContent || '';
  const brain = (status?.brains || []).find((x) => x.id === $('brain').value);
  $('more-sum').textContent = [opt('env'), opt('device'), brain ? brain.label : '', $('headed').checked ? 'watch live' : 'in the background'].filter(Boolean).join(' · ');
}
async function refreshBrains() {
  try { const s = await api('/api/status'); status.brains = s.brains; renderBrains(); } catch { /* server restarting */ }
}
$('brain').addEventListener('change', () => { brainChosen = true; renderBrainHint(); });
['env', 'device', 'headed'].forEach((id) => $(id).addEventListener('change', renderOptionsSummary));

$('start').addEventListener('click', async () => {
  $('start-error').textContent = '';
  $('start').disabled = true;
  try {
    await tidyGoal();
    const missing = [...$('login-rows').querySelectorAll('.login-row.need')];
    if (missing.length) {
      missing[0].querySelectorAll('input')[1].focus();
      throw new Error(`Enter the ${missing.map((r) => r.querySelector('input').value).join(' and ')} under Logins: this test types ${missing.length > 1 ? 'them' : 'it'}.`);
    }
    const { id } = await api('/api/runs', {
      method: 'POST',
      body: {
        brain: $('brain').value, goal: $('goal').value, url: $('url').value.trim(), env: $('env').value, device: $('device').value, headed: $('headed').checked, appName: $('app').selectedOptions[0]?.dataset.url ? $('app').value : '',
        logins: loginRows().filter((r) => r.value), remember: $('remember').checked,
      },
    });
    attach(id);
    if ($('remember').checked) refreshSavedLogins();
  } catch (e) {
    $('start-error').textContent = e.message;
    $('start').disabled = false;
  }
});

// ---------- live ----------
let watching = false; // the shown run was still going when it was opened (scroll to results when it ends)
let lastPending = '';
function attach(id, { scroll = false } = {}) {
  if (source) source.close();
  decisions = {};
  watching = false;
  lastPending = '';
  $('save-msg').textContent = '';
  history.replaceState(null, '', `#run=${id}`);
  source = new EventSource(`/api/runs/${id}/events`);
  let first = true;
  source.addEventListener('run', (ev) => {
    const run = JSON.parse(ev.data);
    if (first) {
      fillForm(run);
      if (scroll) (run.endedAt ? $('results') : $('live')).scrollIntoView({ behavior: 'smooth', block: 'start' });
      first = false;
    }
    render(run);
    if (!run.endedAt) watching = true;
    else {
      source.close(); source = null; loadRuns();
      if (watching) { watching = false; setTimeout(() => $('results').scrollIntoView({ behavior: 'smooth', block: 'start' }), 300); }
    }
  });
  source.onerror = () => { /* server restarted or run ended; the browser retries on its own */ };
}

// Show the run's own goal and settings in the form, so "Start test" can re-run it as is.
function fillForm(run) {
  const origin = (u) => { try { return new URL(u).origin; } catch { return ''; } };
  if (origin($('url').value.trim()) !== origin(run.url)) { $('login-rows').replaceChildren(); syncLoginBox(); }
  if ($('goal').value !== run.goal) $('goal-note').classList.add('hidden');
  $('goal').value = run.goal;
  const match = [...$('app').options].find((o) => o.dataset.url && new URL(o.dataset.url).origin === new URL(run.url).origin);
  $('app').value = match ? match.value : $('app').options[$('app').options.length - 1].value;
  $('url').value = run.url;
  $('env').value = run.env;
  $('device').value = run.device || 'desktop';
  $('headed').checked = run.headed !== false;
  $('env').dispatchEvent(new Event('change'));
  renderOptionsSummary();
  // Logins this run's goal needs that are not filled in yet show up as empty rows to fill.
  refreshSavedLogins().then(tidyGoal);
}

const runAction = (action, body) => current && api(`/api/runs/${current.id}/${action}`, { method: 'POST', body }).catch((e) => alert(e.message));
$('stop').addEventListener('click', () => runAction('stop'));
$('takeover').addEventListener('click', () => runAction(current?.status === 'paused' ? 'resume' : 'pause'));
$('allow').addEventListener('click', () => runAction('reply', { answer: 'allow' }));
$('block').addEventListener('click', () => runAction('reply', { answer: 'block' }));
$('send-answer').addEventListener('click', () => { runAction('reply', { answer: $('answer').value }); $('answer').value = ''; });
$('answer').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('send-answer').click(); });

function render(run) {
  current = run;
  const active = !run.endedAt;
  const [color, text, pulse] = STATUS[run.status] || ['grey', run.status, false];
  const stepCount = run.steps.filter((s) => s.kind === 'action').length;
  $('live-status').replaceChildren(el('span', { class: `dot ${color}${pulse && active ? ' pulse' : ''}` }), active && run.status === 'running' ? `${text} · step ${stepCount}` : text);
  $('start').disabled = active || prodBlocked();
  $('start').textContent = active ? 'Test running…' : 'Start test';
  $('stop').disabled = !active;
  $('takeover').disabled = !active || run.status === 'starting' || run.status === 'queued' || !run.headed;
  $('takeover').title = run.headed ? 'Pause the AI and use the browser window yourself' : 'Take over needs "Show the browser" switched on';
  $('takeover').textContent = run.status === 'paused' ? 'Hand back to AI' : 'Take over';
  $('takeover').classList.toggle('on', run.status === 'paused');

  // question / approval: bring it into view once, and show it in the tab title
  const p = run.pending;
  $('pending').classList.toggle('hidden', !p);
  if (p) {
    const inChat = p.where === 'chat';
    $('pending-q').textContent = inChat ? `${p.question} Answer in your AI chat app.` : p.question;
    $('pending-approve').classList.toggle('hidden', p.type !== 'approve' || inChat);
    $('pending-ask').classList.toggle('hidden', p.type !== 'ask' || inChat);
    const key = `${p.type}:${p.question}`;
    if (key !== lastPending) { lastPending = key; $('pending').scrollIntoView({ behavior: 'smooth', block: 'center' }); if (p.type === 'ask' && !inChat) $('answer').focus(); }
  } else lastPending = '';
  document.title = p ? '⚠ Your answer needed · SuperQA' : active ? `● Testing… · SuperQA` : 'SuperQA · Vibe test';
  // Runs driven from a chat app (Claude Code, Grok Build) are controlled from that app.
  const external = run.ai.provider === 'mcp' && !run.controllable;
  if (external && active) { $('stop').disabled = true; $('takeover').disabled = true; $('stop').title = 'This test is driven from your AI chat app; end it there.'; }

  // frame
  if (run.frame) showFrame(run.id, run.frame.file, run.frame.url);
  else if (!active) { $('frame-img').classList.add('hidden'); $('frame-empty').classList.remove('hidden'); $('frame-empty').textContent = run.error ? 'The test could not start. See the error below.' : 'No screenshot for this run.'; }

  // steps
  const list = $('steps');
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.replaceChildren(...run.steps.map((s) => stepRow(run, s)));
  if (run.error) list.append(el('li', {}, el('span', { class: 'ic bad', text: '!' }), el('span', { class: 'step-text' }, 'Error', el('span', { class: 'step-err', text: run.error }))));
  if (atBottom) list.scrollTop = list.scrollHeight;

  renderResults(run);
}

function showFrame(id, file, url) {
  $('frame-img').src = `/runs/${id}/shots/${file}`;
  $('frame-img').classList.remove('hidden');
  $('frame-empty').classList.add('hidden');
  $('frame-url').textContent = url || '';
}

function stepRow(run, s) {
  let ic = ['info', '•'];
  if (s.kind === 'check') ic = s.status === 'pass' ? ['ok', '✓'] : s.status === 'fail' ? ['bad', '✗'] : ['warn', '■'];
  else if (s.kind === 'think') ic = ['think', '…'];
  else if (s.kind === 'guard') ic = s.ok === false ? ['warn', '!'] : ['ok', '✓'];
  else if (s.kind === 'ask') ic = ['warn', '?'];
  else if (s.ok === false) ic = ['bad', '✗'];
  else if (s.kind === 'action') ic = ['ok', '✓'];
  const li = el('li', {},
    el('span', { class: `ic ${ic[0]}`, text: ic[1] }),
    el('span', { class: `step-text${s.kind === 'think' ? ' think' : ''}` }, s.label, s.error ? el('span', { class: 'step-err', text: s.error.split('\n')[0] }) : null),
  );
  if (s.shot) li.append(el('a', { class: 'link small', text: 'View', title: 'Show this screenshot above', onclick: () => showFrame(run.id, s.shot, '') }));
  return li;
}

// ---------- results ----------
function renderResults(run) {
  const show = !!run.endedAt;
  $('results').classList.toggle('hidden', !show);
  if (!show) return;
  const [color, text] = STATUS[run.status] || ['grey', run.status];
  $('res-pill').className = `pill ${color}`;
  $('res-pill').textContent = text;
  $('res-report').href = `/runs/${run.id}/report.md`;
  const n = (st) => run.checks.filter((c) => c.status === st).length;
  $('res-counts').textContent = `${n('pass')} passed · ${n('fail')} failed · ${n('blocked')} blocked`;
  $('res-summary').textContent = run.summary || (run.error ? `The test stopped with an error: ${run.error}` : 'The AI did not write a summary.');
  $('res-note').textContent = run.note || '';

  $('res-checks').replaceChildren(...(run.checks.length ? run.checks.map((c) => el('li', {},
    el('div', { class: 'check-top' },
      el('span', { class: `ic ${c.status === 'pass' ? 'ok' : c.status === 'fail' ? 'bad' : 'warn'}`, text: c.status === 'pass' ? '✓' : c.status === 'fail' ? '✗' : '■' }),
      el('span', { text: c.title }),
      el('span', { class: 'spacer' }),
      c.shot ? el('a', { class: 'link small', href: `/runs/${run.id}/shots/${c.shot}`, target: '_blank', rel: 'noopener', text: 'Screenshot' }) : null),
    el('div', { class: 'check-body' }, el('b', { text: 'Expected: ' }), c.expected, el('br'), el('b', { text: 'Saw: ' }), c.actual),
  )) : [el('li', { class: 'muted', text: 'No checks were recorded.' })]));

  // Test cases start as kept: one press saves them all. Saved ones can't be changed here.
  $('cases-block').classList.toggle('hidden', !run.cases.length);
  const pr = { P0: 'Critical', P1: 'High', P2: 'Medium', P3: 'Low' };
  const saved = run.cases.length > 0 && run.cases.every((tc) => tc.decision);
  const kept = run.cases.filter((tc) => caseDecision(tc) === 'keep').length;
  $('save-cases').disabled = saved || !kept;
  $('save-cases').textContent = saved ? 'Saved ✓' : kept ? `Save ${kept} test case${kept === 1 ? '' : 's'}` : 'No test cases kept';
  $('res-cases').replaceChildren(...run.cases.map((tc) => {
    const d = caseDecision(tc);
    const keep = el('button', { class: `btn${d === 'keep' ? ' on' : ''}`, text: 'Keep', onclick: () => { decisions[tc.id] = 'keep'; renderResults(run); } });
    const remove = el('button', { class: `btn${d === 'remove' ? ' off-sel' : ''}`, text: 'Remove', onclick: () => { decisions[tc.id] = 'remove'; renderResults(run); } });
    keep.disabled = remove.disabled = saved;
    return el('li', {},
      el('div', { class: 'case-main' },
        el('div', { class: 'case-title' }, tc.title, el('span', { class: 'case-meta', text: `${pr[tc.priority] || tc.priority} · ${tc.type}` })),
        el('ol', {}, ...tc.steps.map((s) => el('li', { text: s }))),
        el('div', { class: 'case-exp' }, el('b', { text: 'Expected: ' }), tc.expected)),
      el('div', { class: 'case-btns' }, keep, remove));
  }));
  const u = run.usage;
  $('res-usage').textContent = run.ai.provider === 'mcp'
    ? `AI: ${run.ai.label} ${run.ai.model || ''} · tokens are counted by that app · run ${run.id}`
    : `AI: ${run.ai.label} · ${run.ai.model} · ${u.calls} AI calls · ${(u.prompt + u.completion).toLocaleString()} tokens · run ${run.id}`;
}

const caseDecision = (tc) => decisions[tc.id] || tc.decision || 'keep';
$('save-cases').addEventListener('click', async () => {
  if (!current) return;
  const all = Object.fromEntries(current.cases.map((tc) => [tc.id, caseDecision(tc)]));
  $('save-cases').disabled = true;
  try {
    const r = await api(`/api/runs/${current.id}/cases`, { method: 'POST', body: { decisions: all } });
    for (const tc of current.cases) tc.decision = all[tc.id];
    decisions = {};
    renderResults(current);
    $('save-msg').textContent = `Added ${r.added} to your test case library (app/${r.file.replace(/\\/g, '/')}, ${r.total} in total).`;
  } catch (e) {
    $('save-cases').disabled = false;
    $('save-msg').textContent = e.message;
  }
});
$('run-again').addEventListener('click', () => { window.scrollTo({ top: 0, behavior: 'smooth' }); $('start').click(); });
$('edit-test').addEventListener('click', () => {
  $('setup').scrollIntoView({ behavior: 'smooth', block: 'start' });
  const g = $('goal');
  g.focus();
  g.setSelectionRange(g.value.length, g.value.length);
});

// ---------- history ----------
async function loadRuns() {
  const runs = await api('/api/runs');
  $('runs').replaceChildren(...(runs.length ? runs.map((r) => {
    const [color, text] = STATUS[r.status] || ['grey', r.status];
    return el('li', { onclick: () => attach(r.id, { scroll: true }) },
      el('span', { class: 'run-status' }, el('span', { class: `dot ${color}` }), text),
      el('span', { class: 'run-goal', text: r.goal }),
      el('span', { class: 'run-when', text: `${r.passed} ✓ ${r.failed} ✗ · ${new Date(r.startedAt).toLocaleString()}` }));
  }) : [el('li', { class: 'muted', text: 'No runs yet. Start your first test above.' })]));
}

loadStatus().catch((e) => { $('key-warning').textContent = `Could not reach SuperQA: ${e.message}`; $('key-warning').classList.remove('hidden'); });
loadRuns().catch(() => {});
