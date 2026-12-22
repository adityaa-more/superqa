import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext } from '@playwright/test';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AUTH_DIR = path.join(APP_ROOT, 'tests', '.auth');

/**
 * Path for cached Playwright storageState (cookies/localStorage) per app slug.
 * Remember to keep tests/.auth/ gitignored — never commit session cookies!
 */
export function authStatePath(slug: string): string {
  const safe = slug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'default';
  return path.join(AUTH_DIR, `${safe}.json`);
}

export function hasAuthState(slug: string): boolean {
  return fs.existsSync(authStatePath(slug));
}

export async function saveAuthState(context: BrowserContext, slug: string): Promise<string> {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const target = authStatePath(slug);
  await context.storageState({ path: target });
  return target;
}
