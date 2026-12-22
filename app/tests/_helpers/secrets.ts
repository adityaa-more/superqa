import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENV_FILE = path.join(APP_ROOT, '.env');
const LOGINS_FILE = path.join(APP_ROOT, 'logins.json');

if (fs.existsSync(ENV_FILE) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(ENV_FILE);
}

/**
 * Retrieve a test secret from .env (SECRET_<NAME>) or app/logins.json for the target origin.
 * Throws a clear error naming the missing key — never hardcode credentials in .spec.ts files.
 */
export function getSecret(name: string, origin?: string): string {
  const key = name.toUpperCase();
  const fromEnv = process.env[`SECRET_${key}`];
  if (fromEnv) return fromEnv;

  if (origin && fs.existsSync(LOGINS_FILE)) {
    try {
      const normalizedOrigin = new URL(origin).origin;
      const store = JSON.parse(fs.readFileSync(LOGINS_FILE, 'utf8'));
      const val = store?.[normalizedOrigin]?.[key];
      if (val) return String(val);
    } catch { /* fall through */ }
  }

  throw new Error(
    `Missing SuperQA secret "${key}". Set SECRET_${key} in app/.env or run: npm run login -- prompt ${origin || '<url>'} ${key}`,
  );
}
