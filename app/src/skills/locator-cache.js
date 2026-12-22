// Distilled from browserbase/stagehand (~21k stars) & bug0inc/qa-agent:
// Lightweight semantic locator cache (per app slug) + browser-use style action loop detector.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../config.js';
import { slugFromApp } from '../library.js';

const CACHE_FILE = path.join(DATA_ROOT, 'testcases', '.locator-cache.json');

function readAll() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { return {}; }
}

export function cacheLocator(appOrSlug, key, locator) {
  if (!appOrSlug || !key || !locator) return;
  const slug = slugFromApp(appOrSlug);
  const all = readAll();
  all[slug] = all[slug] || {};
  all[slug][key] = { locator: String(locator), verifiedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  fs.writeFileSync(CACHE_FILE, JSON.stringify(all, null, 2));
}

export function getCachedLocators(appOrSlug) {
  return readAll()[slugFromApp(appOrSlug)] || {};
}

// Tracks consecutive/repeated failing actions to prevent stuck AI loops (browser-use pattern).
export function createLoopDetector({ threshold = 2 } = {}) {
  const counts = new Map();
  return {
    record(signature, ok) {
      if (ok) {
        counts.delete(signature);
        return '';
      }
      const n = (counts.get(signature) || 0) + 1;
      counts.set(signature, n);
      if (n >= threshold) {
        return `\n[SuperQA loop detector]: Action repeated & failed ${n}× — stop repeating it! Take a fresh snapshot, verify state/URL, or move on and mark blocked.`;
      }
      return '';
    },
  };
}
