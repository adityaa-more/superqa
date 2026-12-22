// Distilled from dubzzz/fast-check (~5.5k stars):
// Property-based counterexample shrinking — helps Bug Hunter pinpoint the MINIMUM input
// that still reproduces a bug (e.g. length 1024 -> 512 -> 256 -> 255, or narrowing a number).

export function generateShrinkCandidates({ kind = 'string', failingValue, passingValue = '' } = {}) {
  if (kind === 'number') {
    const hi = Number(failingValue);
    const lo = Number(passingValue || 0);
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) {
      return { ok: false, error: 'Provide finite failingValue and passingValue numbers.' };
    }
    const candidates = [];
    let a = lo, b = hi;
    for (let i = 0; i < 8 && Math.abs(b - a) > 1; i++) {
      const mid = Math.trunc((a + b) / 2);
      if (mid === a || mid === b) break;
      candidates.push(mid);
      b = mid;
    }
    return {
      ok: true,
      kind: 'number',
      failingValue: hi,
      passingValue: lo,
      candidates: [...new Set([0, ...candidates, hi - 1, hi + 1].filter((n) => Number.isFinite(n)))],
      tip: 'Binary-search between passingValue and failingValue until you find the exact smallest value that still fails.',
    };
  }

  const s = String(failingValue ?? '');
  if (!s.length) return { ok: false, error: 'failingValue string cannot be empty.' };

  const set = new Set();
  // Length halving (binary search for exact max-length cutoff)
  let len = Math.floor(s.length / 2);
  while (len >= 1) {
    set.add(s.slice(0, len));
    if (len === 1) break;
    len = Math.floor(len / 2);
  }
  // Remove second half / first half
  if (s.length > 2) {
    set.add(s.slice(Math.floor(s.length / 2)));
  }
  // Extract non-ASCII / special characters alone (isolates encoding bugs immediately!)
  const specials = s.replace(/[a-zA-Z0-9 ]/g, '');
  if (specials && specials !== s) {
    set.add(specials);
    for (const ch of [...new Set([...specials])].slice(0, 6)) set.add(ch);
  }
  // Single char sample
  set.add(s[0]);

  return {
    ok: true,
    kind: 'string',
    originalLength: s.length,
    candidates: [...set].slice(0, 14),
    tip: 'Test candidates shortest-first to isolate whether the bug is caused by length or a specific character.',
  };
}

export function formatShrinkText(res) {
  if (!res.ok) return `Error: ${res.error}`;
  return [
    `Shrink candidates (${res.kind}):`,
    ...res.candidates.map((c, i) => `${i + 1}. ${typeof c === 'string' ? `(len=${c.length}) ${JSON.stringify(c)}` : c}`),
    `Tip: ${res.tip}`,
  ].join('\n');
}
