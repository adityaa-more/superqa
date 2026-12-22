// Logins (passwords, MPIN, OTP...) the person chose to remember on this PC, per website.
// Stored in app/logins.json, next to .env and with the same protection: a local file that is
// never committed, never sent to the screen (only the names are), and never sent to the AI.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from './config.js';

const FILE = path.join(DATA_ROOT, 'logins.json');
const MAX_LOGINS = 10;

// "Password" -> PASSWORD, "T-PIN" -> TPIN, "trading pin" -> TRADING_PIN
export function loginName(label) {
  const n = String(label ?? '').trim().toUpperCase().replace(/^T-PIN$/, 'TPIN').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[A-Z][A-Z0-9_]{0,29}$/.test(n) ? n : '';
}

// [{ name, value }] from the screen -> { NAME: value }. Empty rows are skipped.
export function cleanLogins(list) {
  const out = {};
  if (!Array.isArray(list)) return out;
  for (const item of list.slice(0, MAX_LOGINS)) {
    const value = String(item?.value ?? '');
    if (!value) continue;
    const name = loginName(item?.name);
    if (!name) throw new Error(`Give each login a name, like Password, MPIN or OTP ("${String(item?.name ?? '').slice(0, 30)}" is not usable).`);
    if (value.length > 200 || /[\r\n]/.test(value)) throw new Error(`The ${name} value must be one line, under 200 characters.`);
    out[name] = value;
  }
  return out;
}

function originOf(url) {
  try { return new URL(url).origin; } catch { return ''; }
}

function readAll() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; }
}

function writeAll(all) {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

export function savedLogins(url) {
  const v = readAll()[originOf(url)];
  return v && typeof v === 'object' ? { ...v } : {};
}

export function savedLoginNames(url) {
  return Object.keys(savedLogins(url));
}

export function rememberLogins(url, logins) {
  const origin = originOf(url);
  if (!origin || !Object.keys(logins).length) return;
  const all = readAll();
  all[origin] = { ...(all[origin] || {}), ...logins };
  writeAll(all);
}

// name left out: forget every login saved for that website.
export function forgetLogins(url, name) {
  const origin = originOf(url);
  const all = readAll();
  if (!all[origin]) return;
  if (name) delete all[origin][name];
  if (!name || !Object.keys(all[origin]).length) delete all[origin];
  writeAll(all);
}
