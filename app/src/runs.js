// Where runs are kept: app/runs/<run-id>/ with run.json, report.md and shots/*.jpeg
// Delegates test-case & bug persistence to app/src/library.js.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from './config.js';
import { CASES_DIR, saveRunDecisions } from './library.js';

export const RUNS_DIR = path.join(DATA_ROOT, 'runs');
export { CASES_DIR };
const ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;

export function newRunId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`;
}

export function isRunId(id) {
  return ID_RE.test(String(id));
}

export function runDir(id) {
  if (!isRunId(id)) throw new Error('bad run id');
  return path.join(RUNS_DIR, id);
}

export function saveRun(run) {
  const dir = runDir(run.id);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  const data = JSON.stringify(run, null, 2);
  const target = path.join(dir, 'run.json');
  const tmp = path.join(dir, 'run.json.tmp');
  fs.writeFileSync(tmp, data);
  for (let i = 0; i < 5; i++) {
    try { fs.renameSync(tmp, target); return; } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      const until = Date.now() + 15; while (Date.now() < until) { /* short wait */ }
    }
  }
  fs.writeFileSync(target, data);
  try { fs.rmSync(tmp); } catch { /* ignore */ }
}

export function loadRun(id) {
  const file = path.join(runDir(id), 'run.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

export function closeOrphanRuns(maxMinutes = 15) {
  if (!fs.existsSync(RUNS_DIR)) return 0;
  let closed = 0;
  for (const id of fs.readdirSync(RUNS_DIR).filter(isRunId).sort().reverse().slice(0, 50)) {
    let run;
    try { run = loadRun(id); } catch { continue; }
    if (!run || run.endedAt) continue;
    const ageMin = (Date.now() - Date.parse(run.startedAt)) / 60000;
    const gone = run.owner ? !isAlive(run.owner) : ageMin > maxMinutes + 60;
    if (!gone) continue;
    run.status = 'stopped';
    run.pending = null;
    run.endedAt = new Date().toISOString();
    run.note = 'This test was cut off: the AI chat (or SuperQA) was closed or reloaded before it finished. Checks recorded before that are kept.';
    try { saveRun(run); writeReport(run); closed++; } catch { /* try again next time */ }
  }
  return closed;
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export function listRuns(limit = 20) {
  if (!fs.existsSync(RUNS_DIR)) return [];
  return fs.readdirSync(RUNS_DIR)
    .filter(isRunId)
    .sort()
    .reverse()
    .slice(0, limit)
    .map((id) => loadRun(id))
    .filter(Boolean)
    .map(({ id, goal, url, appName, env, status, startedAt, checks = [], bugs = [], layer, driver, mode, module }) => ({
      id, goal, url, appName: appName || '', env, status, startedAt,
      layer: layer || 'web', driver: driver || 'playwright', mode: mode || 'high', module: module || '',
      passed: checks.filter((c) => c.status === 'pass').length,
      failed: checks.filter((c) => c.status === 'fail').length,
      bugs: bugs.length,
    }));
}

export function writeReport(run) {
  const icon = { pass: 'PASS', fail: 'FAIL', blocked: 'BLOCKED' };
  const bugs = Array.isArray(run.bugs) ? run.bugs : [];
  const sevOrder = { blocker: 0, critical: 1, major: 2, minor: 3, cosmetic: 4 };
  const sortedBugs = [...bugs].sort((a, b) => (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9));

  const lines = [
    `# SuperQA report`,
    '',
    `- **Goal:** ${run.goal}`,
    `- **App:** ${run.url} (${run.env}${run.device ? `, ${run.device}` : ''})`,
    `- **Layer / Driver / Mode:** ${run.layer || 'web'} / ${run.driver || 'playwright'} / ${String(run.mode || 'high').toUpperCase()}${run.module ? ` (module: ${run.module})` : ''}`,
    `- **Result:** ${run.status.toUpperCase()}`,
    `- **AI:** ${run.ai.label}, ${run.ai.model}`,
    `- **When:** ${run.startedAt} to ${run.endedAt || '-'}`,
    run.rigor ? `- **Bug Hunter Rigor:** ${run.rigor.score}/100 (${run.rigor.grade}) — ${run.rigor.testedProbes}/${run.rigor.totalProbes} probes, ${run.rigor.passiveSignals} passive signal(s)` : null,
    run.rigor?.stabilityGate ? `- **Stability Gate:** ${run.rigor.stabilityGate.verdict} — ${run.rigor.stabilityGate.reason}` : null,
    run.ai.provider === 'mcp'
      ? `- **Usage:** counted by ${run.ai.label}`
      : `- **Usage:** ${run.usage.calls} AI calls, ${run.usage.prompt + run.usage.completion} tokens`,
    '',
    '## Summary',
    '',
    run.summary || '_No summary._',
    run.rigor?.advisory ? `\n> **Rigor advisory:** ${run.rigor.advisory}` : null,
    '',
    '## Checks',
    '',
    '| # | Check | Expected | Actual | Result | Evidence |',
    '|---|---|---|---|---|---|',
    ...(run.checks || []).map((c, i) => `| ${i + 1} | ${cell(c.title)} | ${cell(c.expected)} | ${cell(c.actual)} | ${icon[c.status] || c.status} | ${c.shot ? `[screenshot](shots/${c.shot})` : '-'} |`),
    '',
  ];

  if (sortedBugs.length) {
    lines.push('## Bugs found', '');
    lines.push('| ID | Severity | Module | Layer | Bug | Expected | Actual | Evidence |');
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const b of sortedBugs) {
      const ev = b.shot ? `[screenshot](shots/${b.shot})` : (b.evidence?.jtlSummary || b.evidence?.apiTrace || b.evidence?.queryHash || '-');
      lines.push(`| ${b.id} | ${b.severity.toUpperCase()} | ${b.module} | ${b.layer} | ${cell(b.title)} | ${cell(b.expected)} | ${cell(b.actual)} | ${ev} |`);
    }
    lines.push('');
  }

  if (Array.isArray(run.huntCharter?.probes) && run.huntCharter.probes.length) {
    lines.push('## Hunt Charter Probe Coverage', '');
    lines.push('| Probe | Category | Status | Note |');
    lines.push('|---|---|---|---|');
    for (const p of run.huntCharter.probes) {
      lines.push(`| ${p.id} | ${cell(p.category)} | ${String(p.status || 'pending').toUpperCase()} | ${cell(p.note || '-')} |`);
    }
    lines.push('');
  }

  if (Array.isArray(run.passiveFindings) && run.passiveFindings.length) {
    lines.push('## Passive Scanner Signals', '');
    lines.push('| Severity | Category | Signal | Detail |');
    lines.push('|---|---|---|---|');
    for (const f of run.passiveFindings) {
      lines.push(`| ${String(f.severity || 'minor').toUpperCase()} | ${cell(f.category)} | ${cell(f.title)} | ${cell(f.detail)} |`);
    }
    lines.push('');
  }

  lines.push(
    '## Suggested regression test cases',
    '',
    ...(run.cases || []).flatMap((tc) => [
      `### ${tc.title} (${tc.priority}, ${tc.suite || tc.type}, ${tc.layer || run.layer || 'web'})`,
      '',
      ...(tc.steps || []).map((s, i) => `${i + 1}. ${s}`),
      '',
      `**Expected:** ${tc.expected}`,
      '',
    ]),
    '## Steps the AI took',
    '',
    ...(run.steps || []).map((s) => `${s.n}. ${s.label}${s.ok === false ? ' (failed)' : ''}`),
    '',
  );
  fs.writeFileSync(path.join(runDir(run.id), 'report.md'), lines.join('\n'));
}

// Backward-compatible wrapper used by server.js UI
export function saveCases(run, decisions) {
  return saveRunDecisions(run, { caseDecisions: decisions, saveBugs: true });
}

function cell(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
