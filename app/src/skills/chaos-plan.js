// Distilled from marmelab/gremlins.js (~8.5k stars):
// Generates a bounded, dangerWords-safe chaos burst checklist for Bug Hunter to stress-test
// race conditions, modal leaks, scroll/resize glitches, and unhandled exceptions on dev/staging.

export function generateChaosPlan({ env = 'dev', dangerWords = [], focus = 'current screen' } = {}) {
  if (env === 'prod') {
    return {
      ok: false,
      error: 'Chaos/monkey bursts are hard-blocked on Production. Use dev or staging.',
    };
  }
  const avoid = dangerWords.length ? dangerWords.slice(0, 12).join(', ') : 'pay, order, buy, sell, delete, logout, transfer';
  const actions = [
    { step: 1, action: 'Rapid double-click on safe non-destructive primary control (tab/filter/sort/expand)', checks: 'No duplicate items, stuck spinner, or console error.' },
    { step: 2, action: 'Open and immediately Escape/close a modal/dropdown 3 times in a row', checks: 'No leaked backdrop, frozen scroll, or lost focus.' },
    { step: 3, action: 'Type fast, clear, and paste a Unicode/whitespace string in search/filter', checks: 'No stale race-condition results overwriting newer query.' },
    { step: 4, action: 'Resize viewport 1280×800 → 375×812 → 768×1024 → 1280×800', checks: 'No clipped buttons, horizontal overflow, or invisible menu.' },
    { step: 5, action: 'Press Back → Forward → Reload quickly', checks: 'No blank screen, hydration mismatch, or lost state.' },
    { step: 6, action: 'Finish with vibe_deep_scan to catch any silent console/4xx/5xx/N+1 errors triggered by the burst', checks: 'Zero uncaught runtime errors.' },
  ];
  return {
    ok: true,
    focus,
    safetyRule: `STRICTLY SKIP any control matching dangerWords (${avoid}) or Logout.`,
    actions,
  };
}

export function formatChaosText(res) {
  if (!res.ok) return `Error: ${res.error}`;
  return [
    `Gremlins-style safe chaos burst plan (${res.focus}):`,
    `Safety: ${res.safetyRule}`,
    ...res.actions.map((a) => `${a.step}. ${a.action} — verify: ${a.checks}`),
  ].join('\n');
}
