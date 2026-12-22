// Zero-false-positive WCAG accessibility audit powered by @axe-core/playwright.
// Runs inside SuperQA plain code (never exposes raw browser_evaluate to the AI).
// Respects allowedOrigins and optionally reuses cached storageState under app/tests/.auth/<slug>.json.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { APP_ROOT } from './config.js';
import { originAllowed, safeOrigin } from './drivers/policies.js';
import { slugFromApp } from './library.js';

export async function runA11yAudit({ url, allowedOrigins = [], storageStateSlug = '', tags = ['wcag2a', 'wcag2aa'] } = {}) {
  let parsed;
  try { parsed = new URL(String(url || '').trim()); } catch {
    return { ok: false, error: 'Provide a full http(s) URL to audit.' };
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    return { ok: false, error: 'Only http:// and https:// URLs can be audited.' };
  }
  if (allowedOrigins.length && !originAllowed(parsed.href, allowedOrigins)) {
    return { ok: false, error: `Origin ${safeOrigin(parsed.href)} is outside allowedOrigins (${allowedOrigins.join(', ')}).` };
  }

  let storageState;
  if (storageStateSlug) {
    const candidate = path.join(APP_ROOT, 'tests', '.auth', `${slugFromApp(storageStateSlug)}.json`);
    if (fs.existsSync(candidate)) storageState = candidate;
  }

  let browser;
  try {
    try {
      browser = await chromium.launch({ headless: true, channel: process.env.SUPERQA_BROWSER || 'chrome' });
    } catch {
      browser = await chromium.launch({ headless: true });
    }
    const ctx = await browser.newContext(storageState ? { storageState } : {});
    const page = await ctx.newPage();
    await page.goto(parsed.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(400); // allow brief client hydration before scan

    const results = await new AxeBuilder({ page }).withTags(tags).analyze();
    const violations = results.violations.map((v) => ({
      id: v.id,
      impact: v.impact || 'minor',
      description: v.description,
      help: v.help,
      helpUrl: v.helpUrl,
      nodeCount: v.nodes.length,
      samples: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
    }));

    return {
      ok: true,
      url: parsed.href,
      passedRules: results.passes.length,
      incompleteCount: results.incomplete.length,
      violationCount: violations.length,
      violations,
    };
  } catch (e) {
    return { ok: false, error: `axe-core audit failed: ${e.message}` };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

export function formatA11yText(res) {
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.violationCount) {
    return `axe-core audit clean on ${res.url}: 0 WCAG violations (${res.passedRules} rules passed, ${res.incompleteCount} incomplete).`;
  }
  const lines = [
    `axe-core found ${res.violationCount} WCAG violation(s) on ${res.url} (${res.passedRules} rules passed):`,
  ];
  for (const v of res.violations) {
    lines.push(`- [${v.impact.toUpperCase()}] ${v.id}: ${v.help} (${v.nodeCount} node(s): ${v.samples.join(', ')})`);
  }
  return lines.join('\n');
}
