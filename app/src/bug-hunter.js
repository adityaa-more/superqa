// Adversarial Bug Hunter Engine — Mode-Budgeted Attack Probe Matrix (low / high / max / auto),
// Progressive Stability Gate (never run max on brittle apps!), and objective Rigor scoring.

export const HUNT_MODES = {
  low: {
    id: 'low',
    label: 'LOW (Fast Deep Smoke)',
    maxSteps: 15,
    maxMinutes: 5,
    maxResultChars: 12000,
    minChecks: 4,
    minProbes: 2,
    includeAxe: false,
    includeSecHeaders: true,
    includePayloads: false,
    includeChaos: false,
    includeApiFuzz: false,
    includeShrink: false,
    maxLooks: 0,
    viewports: ['1280x800'],
    probeIds: ['silent_runtime', 'validation_drift', 'security_hygiene'],
    bestFor: 'New, early-stage, or brittle apps; fast PR checks; minimal tokens.',
  },
  high: {
    id: 'high',
    label: 'HIGH (Standard Adversarial)',
    maxSteps: 35,
    maxMinutes: 12,
    maxResultChars: 20000,
    minChecks: 8,
    minProbes: 5,
    includeAxe: true,
    includeSecHeaders: true,
    includePayloads: true,
    includeChaos: true,
    includeApiFuzz: false,
    includeShrink: true,
    maxLooks: 3,
    viewports: ['1280x800', '375x812'],
    probeIds: ['state_race', 'boundary_precision', 'validation_drift', 'silent_runtime', 'security_hygiene', 'a11y_responsive', 'resilience_empty', 'mobile_lifecycle', 'perf_tail_sla', 'db_integrity', 'api_contract'],
    bestFor: 'Stable apps, pre-release feature QA, finding real bugs past happy paths.',
  },
  max: {
    id: 'max',
    label: 'MAX (Exhaustive Red-Team QA)',
    maxSteps: 60,
    maxMinutes: 20,
    maxResultChars: 35000,
    minChecks: 14,
    minProbes: 7,
    includeAxe: true,
    includeSecHeaders: true,
    includePayloads: true,
    includeChaos: true,
    includeApiFuzz: true,
    includeShrink: true,
    maxLooks: 6,
    viewports: ['1280x800', '768x1024', '375x812'],
    probeIds: ['state_race', 'boundary_precision', 'validation_drift', 'silent_runtime', 'security_hygiene', 'a11y_responsive', 'resilience_empty', 'mobile_lifecycle', 'perf_tail_sla', 'db_integrity', 'api_contract'],
    bestFor: 'Rock-solid apps before major releases (escalate ONLY after high is green).',
  },
};

export function resolveHuntMode(requested = 'auto', { openBugs = [], existingCases = [], recentRuns = [] } = {}) {
  const req = String(requested || 'auto').trim().toLowerCase();
  if (req === 'low' || req === 'high' || req === 'max') {
    return { mode: HUNT_MODES[req], reason: `explicitly requested "${req}"` };
  }
  // Auto mode: safest progressive default — never jump straight to max!
  const hasCriticalOpen = openBugs.some((b) => b.severity === 'blocker' || b.severity === 'critical');
  const hasCleanRun = recentRuns.some((r) => r.status === 'passed' && (r.failed || 0) === 0);
  if (hasCriticalOpen) {
    return { mode: HUNT_MODES.low, reason: 'auto selected LOW (open blocker/critical bug exists — stabilize first)' };
  }
  if (!hasCleanRun && existingCases.length < 3) {
    return { mode: HUNT_MODES.low, reason: 'auto selected LOW (early-stage/untested app — prove core stability before high/max)' };
  }
  return { mode: HUNT_MODES.high, reason: 'auto selected HIGH (app has prior clean coverage; escalate to MAX only after HIGH is green)' };
}

export const PROBE_CATALOG = [
  // ---- Web / Core Functional Probes ----
  {
    id: 'state_race',
    category: 'State & Concurrency',
    layers: ['web', 'mobile'],
    severityPotential: 'high',
    title: 'Double-submit, reload & back/forward corruption',
    probes: [
      'Double-click / rapidly submit primary actions (login, save, add-to-cart, filter) — check for duplicate records, stuck spinners, or broken totals.',
      'Reload (refresh) mid-flow or right after state change — verify state persists cleanly without blank screens, duplicate submits, or lost inputs.',
      'Use Back then Forward after form submit or logout — verify protected/stale state does not leak back.',
      'Open the same target URL directly (deep link) in a fresh context — verify routing, guards, and hydration work.',
    ],
  },
  {
    id: 'boundary_precision',
    category: 'Boundary & Numeric Precision',
    layers: ['web', 'mobile', 'api'],
    severityPotential: 'high',
    title: 'Naughty-strings, math/rounding & dirty paste inputs',
    probes: [
      'Pull proven inputs via `vibe_toolkit({ action: "payloads" })` (curated naughty-strings: Unicode/RTL/emoji ZWJ/combining marks, zero-width space, quotes, 256/1024-char boundaries, reserved keys `__proto__`/`null`/`NaN`).',
      'Numeric fields: 0, -0, negative, decimal (0.1 + 0.2), 9007199254740993 (>MAX_SAFE_INTEGER), leading zeros, currency symbols/commas pasted in.',
      'Verify calculated totals, taxes, discounts, counts, and rounding match exact arithmetic (never trust displayed totals blindly).',
      'Date boundaries: valid leap day (2024-02-29), invalid leap day (2025-02-29), Unix epoch (1970-01-01).',
    ],
  },
  {
    id: 'validation_drift',
    category: 'Validation & Error Handling',
    layers: ['web', 'mobile', 'api'],
    severityPotential: 'high',
    title: 'Client/server drift, stale errors & partial saves',
    probes: [
      'Submit invalid input, then fix ONLY one field — verify stale error messages clear accurately and valid fields aren\'t reset.',
      'Trigger blur/inline validation vs clicking Submit directly — check for mismatched or silent missing messages.',
      'Cancel/Escape a modal or dirty form — check whether partial changes leaked or reopened with stale values.',
      'Check disabled button logic — does a button stay permanently disabled after a valid correction or failed request?',
    ],
  },
  {
    id: 'silent_runtime',
    category: 'Silent Runtime & Network',
    layers: ['web'],
    severityPotential: 'high',
    title: 'Console errors, failed/slow/N+1 calls & text leaks',
    probes: [
      'Run vibe_deep_scan to inspect console errors, unhandled promise rejections, 4xx/5xx responses, and slow (>2s) API calls.',
      'Watch for duplicate identical network requests fired on a single navigation/click (N+1 or double-effect bugs).',
      'Scan visible UI for leaked tokens: NaN, undefined, null, [object Object], Invalid Date, untranslated i18n keys, or raw stack traces.',
    ],
  },
  {
    id: 'security_hygiene',
    category: 'Safe Security & Privacy Hygiene (OWASP WSTG)',
    layers: ['web', 'api', 'mobile'],
    severityPotential: 'high',
    title: 'OWASP WSTG non-destructive reflection, leakage & auth hygiene',
    probes: [
      '[WSTG-INPV-01] Enter inert marker text (`<b>sqa</b>`, `"sqa-marker\'test`) in search/text fields — confirm literal text rendering, never parsed HTML/DOM.',
      '[WSTG-INFO-01] Check URL bar & network params — confirm passwords, PINs, OTPs, emails, or tokens never appear in GET query strings.',
      '[WSTG-ERRH-01] Verify password/PIN inputs are masked (not plain textbox) and error messages do not leak stack traces or internal DB details.',
      '[WSTG-SESS-02] Verify logout clears protected view content and does not expose authenticated state via browser Back.',
      '[WSTG-ATHN-06] Confirm weak-error/enumeration safety (invalid user vs wrong password behavior noted without account lockout).',
    ],
  },
  {
    id: 'a11y_responsive',
    category: 'Accessibility, Keyboard & Layout',
    layers: ['web'],
    severityPotential: 'medium',
    title: 'Keyboard navigation, focus, ARIA & mobile viewport',
    probes: [
      'Resize to mobile width (375×812) and tablet (768×1024) — check horizontal overflow, clipped buttons, overlapping headers, or unreadable text.',
      'Traverse key flow with Tab / Shift+Tab / Enter / Escape — confirm modals trap/restore focus and Escape closes dialogs.',
      'Check interactive controls from snapshot for missing accessible names, duplicate ambiguous labels, or missing error alert semantics.',
    ],
  },
  {
    id: 'resilience_empty',
    category: 'Resilience & Empty/Extreme States',
    layers: ['web', 'mobile'],
    severityPotential: 'medium',
    title: 'Empty search, invalid routes & repeated transitions',
    probes: [
      'Search/filter for a guaranteed zero-match string (e.g. `zzz_no_match_999`) — verify a clean empty state, not a blank screen or spinner.',
      'Visit a nonexistent route under the same origin (e.g. `/__nonexistent_sqa_check__`) — verify clean 404 handling (no 500 or raw crash).',
      'Repeat open/close modal or filter toggle 3× rapidly — confirm no leaked backdrop, frozen scroll, or duplicated items.',
    ],
  },

  // ---- Mobile-Specific Probes ----
  {
    id: 'mobile_lifecycle',
    category: 'Mobile Lifecycle & Input',
    layers: ['mobile'],
    severityPotential: 'high',
    title: 'Orientation, background/resume, keyboard & back stack',
    probes: [
      'Rotate portrait ↔ landscape mid-form — verify inputs and scroll position remain usable without clipped CTAs.',
      'Check soft keyboard occlusion — ensure focused inputs and submit buttons remain reachable.',
      'Exercise hardware/system back navigation and rapid double-taps across screens.',
      'Background/resume the app — verify auth/session state and drafts survive cleanly.',
    ],
  },

  // ---- Performance-Specific Probes ----
  {
    id: 'perf_tail_sla',
    category: 'Performance & Tail Latency',
    layers: ['perf'],
    severityPotential: 'high',
    title: 'Tail latency (p95/p99), error cliff & payload bloat',
    probes: [
      'Compare p50 vs p95 vs p99 latency under gentle ramp — look for sudden tail-latency cliffs (GC, lock contention, pool exhaustion).',
      'Check error rate & timeout distribution (429, 502, 503, socket reset), not just average response time.',
      'Inspect repeated-endpoint throughput and payload size growth for paginated/search endpoints.',
    ],
  },

  // ---- Database-Specific Probes ----
  {
    id: 'db_integrity',
    category: 'DB Data Integrity (Read-Only)',
    layers: ['db'],
    severityPotential: 'high',
    title: 'Orphans, duplicates, precision & timezone drift',
    probes: [
      'Check for duplicate business keys (users/emails/orders/reference IDs) where uniqueness is expected.',
      'Check for orphan child rows missing valid parent references.',
      'Check numeric/money precision & rounding mismatches between UI totals and stored DB rows.',
      'Check UTC vs local timezone shifts and null/stale `updated_at` timestamps after state changes.',
    ],
  },

  // ---- API-Specific Probes ----
  {
    id: 'api_contract',
    category: 'API Contract & Status Hygiene',
    layers: ['api'],
    severityPotential: 'high',
    title: 'Status/body mismatch, pagination bounds & auth errors',
    probes: [
      'Watch for HTTP 200 responses carrying error payloads (`{ ok: false }` / `{ error: ... }`).',
      'Test missing/invalid/boundary query params (`limit=0`, `limit=10000`, `page=-1`, unknown sort key).',
      'Verify unauthorized/invalid token calls return proper 401/403 without leaking internal stack traces.',
    ],
  },
];

export function buildHuntCharter({ layer = 'web', env = 'dev', mode = 'high', module = '', brd = '', existingCases = [], openBugs = [] } = {}) {
  const modeCfg = HUNT_MODES[mode] || HUNT_MODES.high;
  const isProd = env === 'prod';
  const allowedIds = new Set(modeCfg.probeIds);
  const relevant = PROBE_CATALOG.filter((p) => p.layers.includes(layer) && (allowedIds.has(p.id) || (layer !== 'web' && p.layers.length === 1 && p.layers[0] === layer)));
  const probes = relevant.map((p) => ({
    id: p.id,
    category: p.category,
    severityPotential: p.severityPotential,
    title: p.title,
    items: isProd && p.id === 'state_race'
      ? p.probes.filter((x) => !/submit|add-to-cart|save|duplicate records/i.test(x))
      : modeCfg.id === 'low' ? p.probes.slice(0, 2) : p.probes,
    status: 'pending', // pending | tested | bug_found | skipped | na
    note: '',
  }));

  const targetDepth = isProd ? `safe-read-only-${modeCfg.id}` : `adversarial-${modeCfg.id}`;
  const minChecks = isProd ? Math.min(5, modeCfg.minChecks) : modeCfg.minChecks;
  const minProbes = Math.min(probes.length, isProd ? Math.min(3, modeCfg.minProbes) : modeCfg.minProbes);

  return {
    mode: modeCfg.id,
    modeLabel: modeCfg.label,
    layer,
    env,
    module: module || 'auto',
    targetDepth,
    minChecks,
    minProbes,
    viewports: modeCfg.viewports,
    hasBrd: !!brd,
    gapHint: existingCases.length
      ? `Skip happy-path repeats covered by ${existingCases.length} existing case(s).`
      : 'Map the core flow quickly, then probe failure modes.',
    knownBugCount: openBugs.length,
    probes,
  };
}

export function formatCharterText(charter) {
  if (!charter?.probes?.length) return '';
  const isLow = charter.mode === 'low';
  const lines = [
    `Mode: ${charter.modeLabel || charter.mode?.toUpperCase()} | Depth: ${charter.targetDepth.toUpperCase()} | Min rigor: >=${charter.minChecks} checks, >=${charter.minProbes}/${charter.probes.length} probes | Viewports: ${(charter.viewports || ['1280x800']).join(', ')}.`,
    charter.gapHint,
  ];
  if (isLow) {
    lines.push('Token-saver checklist (mark each with `mark_probe`):');
    for (const p of charter.probes) lines.push(`- [${p.id}] ${p.category}: ${p.items[0]}`);
    return lines.join('\n');
  }
  lines.push('Attack Probes (mark each with `mark_probe`):');
  for (const p of charter.probes) {
    lines.push(`\n### [${p.id}] ${p.category}`);
    for (const item of p.items) lines.push(`- ${item}`);
  }
  return lines.join('\n');
}

export function computeRigorScore(run) {
  const charter = run?.huntCharter;
  const probes = Array.isArray(charter?.probes) ? charter.probes : [];
  const totalProbes = probes.length || 1;
  const tested = probes.filter((p) => ['tested', 'bug_found', 'na'].includes(p.status)).length;
  const bugProbes = probes.filter((p) => p.status === 'bug_found').length;
  const unprobed = probes.filter((p) => p.status === 'pending').map((p) => ({ id: p.id, category: p.category, title: p.title }));

  const checks = Array.isArray(run?.checks) ? run.checks.length : 0;
  const bugs = Array.isArray(run?.bugs) ? run.bugs.length : 0;
  const passiveCount = Array.isArray(run?.passiveFindings) ? run.passiveFindings.length : 0;
  const deepScanned = !!run?.deepScanned;

  // Weighted 0–100 score:
  //  - 45 pts: charter probe coverage
  //  - 25 pts: check depth (capped at 10 checks)
  //  - 15 pts: passive/runtime deep scan executed
  //  - 15 pts: real bug yield OR thorough verified clean run (>=80% probes tested)
  const probePts = Math.round((tested / totalProbes) * 45);
  const checkPts = Math.min(25, Math.round((checks / Math.max(1, charter?.minChecks || 8)) * 25));
  const scanPts = deepScanned ? 15 : 0;
  const depthBonus = bugs > 0 ? 15 : (tested / totalProbes >= 0.8 ? 15 : Math.round((tested / totalProbes) * 8));
  const score = Math.min(100, probePts + checkPts + scanPts + depthBonus);

  const grade = score >= 80 ? 'DEEP' : score >= 55 ? 'SOLID' : 'SURFACE';
  const isSurfaceOnly = score < 55 || (bugs === 0 && (tested < (charter?.minProbes || 4) || checks < (charter?.minChecks || 8)));

  // Progressive Stability Gate: decides whether to HOLD / ESCALATE / BAIL OUT
  const modeId = charter?.mode || 'high';
  const severeCount = (Array.isArray(run?.bugs) ? run.bugs : []).filter((b) => b.severity === 'blocker' || b.severity === 'critical').length;
  const failedChecks = (Array.isArray(run?.checks) ? run.checks : []).filter((c) => c.status === 'fail' || c.status === 'blocked').length;
  let stabilityGate = { verdict: 'HOLD', nextMode: modeId, reason: '' };
  if (modeId === 'low') {
    if (severeCount > 0 || failedChecks > 0) {
      stabilityGate = { verdict: 'HOLD_AT_LOW', nextMode: 'low', reason: `Found ${severeCount} blocker/critical bug(s) and ${failedChecks} failed/blocked check(s). Stabilize before escalating to HIGH/MAX.` };
    } else {
      stabilityGate = { verdict: 'READY_FOR_HIGH', nextMode: 'high', reason: 'Core flow looks stable — safe to escalate to mode="high".' };
    }
  } else if (modeId === 'high') {
    if (severeCount > 0) {
      stabilityGate = { verdict: 'FIX_BEFORE_MAX', nextMode: 'high', reason: `${severeCount} blocker/critical bug(s) open — fix before spending tokens on MAX.` };
    } else if (!isSurfaceOnly) {
      stabilityGate = { verdict: 'READY_FOR_MAX', nextMode: 'max', reason: 'HIGH pass is clean/solid — ready for mode="max" pre-release audit.' };
    } else {
      stabilityGate = { verdict: 'HOLD_AT_HIGH', nextMode: 'high', reason: 'Finish remaining HIGH probes before escalating to MAX.' };
    }
  } else if (modeId === 'max') {
    if (severeCount >= 2) {
      stabilityGate = { verdict: 'BAILOUT_UNSTABLE', nextMode: 'low', reason: `MAX hit ${severeCount} blocker/critical bugs — stop burning tokens and stabilize on LOW first.` };
    } else {
      stabilityGate = { verdict: 'COMPLETE', nextMode: 'max', reason: 'MAX exhaustive hunt complete.' };
    }
  }

  let advisory = '';
  if (bugs === 0 && isSurfaceOnly) {
    const next = unprobed.slice(0, 3).map((p) => `${p.id} (${p.category})`).join(', ');
    advisory = `LOW RIGOR (0 bugs found, score ${score}/100): only ${checks} check(s) and ${tested}/${totalProbes} probe categories covered${deepScanned ? '' : ', and vibe_deep_scan was not run'}. Before calling this app "clean", probe: ${next || 'additional boundary/runtime checks'}.`;
  } else if (passiveCount > 0 && bugs === 0) {
    advisory = `Passive scanner spotted ${passiveCount} suspicious signal(s) — verify whether they are real defects before concluding 0 bugs.`;
  }

  return {
    mode: modeId,
    score,
    grade,
    testedProbes: tested,
    totalProbes: probes.length,
    bugProbes,
    checks,
    bugs,
    passiveSignals: passiveCount,
    deepScanned,
    isSurfaceOnly,
    unprobed,
    stabilityGate,
    advisory,
  };
}
