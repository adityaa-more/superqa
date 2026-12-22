// Pluggable MCP Driver Registry.
// Resolves driver configs from superqa.config.json, launches only the requested driver(s)
// (lazy/profile loading so AI tool lists stay small and accurate), and reports health for doctor/UI.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { APP_ROOT } from '../config.js';
import { DRIVER_CATALOG, DRIVER_WARNINGS, LAYER_PROFILES } from './catalog.js';
import { startStdioMcp } from './mcp-client.js';

const PLAYWRIGHT_MCP_CLI = path.join(APP_ROOT, 'node_modules', '@playwright', 'mcp', 'cli.js');

export function resolveDriverConfig(cfg, id) {
  const base = DRIVER_CATALOG[id];
  if (!base) return null;
  const user = cfg?.drivers?.[id] || {};
  return {
    ...base,
    ...user,
    id,
    enabled: user.enabled !== undefined ? !!user.enabled : !!base.defaultEnabled,
    limits: { ...(cfg?.perf || {}), ...(cfg?.db || {}), ...(user.limits || {}) },
  };
}

export function listDriverStatuses(cfg) {
  return Object.keys(DRIVER_CATALOG).map((id) => {
    const d = resolveDriverConfig(cfg, id);
    const health = probeDriver(d);
    return {
      id: d.id,
      name: d.name,
      layer: d.layer,
      policy: d.policy,
      enabled: d.enabled,
      isDefaultForLayer: !!d.isDefaultForLayer,
      license: d.license,
      package: d.package,
      repo: d.repo,
      description: d.description,
      available: health.available,
      statusNote: health.note,
      alternatives: d.alternatives || [],
      companions: d.companions || [],
    };
  });
}

export function driverWarnings() {
  return DRIVER_WARNINGS;
}

export function resolveProfileDrivers(cfg, requested) {
  const raw = String(requested || 'playwright').trim().toLowerCase();
  if (LAYER_PROFILES[raw]) return LAYER_PROFILES[raw];
  if (raw.includes('+')) {
    const ids = raw.split('+').map((s) => s.trim()).filter(Boolean);
    const valid = ids.filter((id) => DRIVER_CATALOG[id]);
    if (valid.length) return valid;
  }
  if (DRIVER_CATALOG[raw]) return [raw];
  return ['playwright'];
}

function binaryExists(bin) {
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    execFileSync(cmd, [bin], { stdio: 'ignore', timeout: 2000 });
    return true;
  } catch { return false; }
}

export function probeDriver(d) {
  if (d.launch?.kind === 'local-playwright') {
    const ok = fs.existsSync(PLAYWRIGHT_MCP_CLI);
    return { available: ok, note: ok ? 'Installed locally in app/node_modules' : 'Run npm install inside app/' };
  }
  if (d.command) {
    return { available: true, note: `Custom command configured: ${d.command}` };
  }
  if (d.launch?.kind === 'custom-cmd') {
    const fromEnv = d.launch.envHint && process.env[d.launch.envHint];
    if (fromEnv) return { available: true, note: `Configured via ${d.launch.envHint}` };
    const missingBins = (d.binaries || []).filter((b) => !binaryExists(b));
    if (d.launch.defaultCmd && binaryExists(d.launch.defaultCmd)) {
      return { available: true, note: `Ready via ${d.launch.defaultCmd}${missingBins.length ? ` (optional local CLI missing: ${missingBins.join(', ')})` : ''}` };
    }
    if (d.binaries?.length && missingBins.length === 0) {
      return { available: true, note: `Local binaries found (${d.binaries.join(', ')}); MCP server cmd optional` };
    }
    return {
      available: false,
      note: `${d.launch.note}${missingBins.length ? ` Missing binaries: ${missingBins.join(', ')}.` : ''}`,
    };
  }
  const missingBins = (d.binaries || []).filter((b) => !binaryExists(b));
  if (d.binaries?.length && missingBins.length) {
    return { available: false, note: `npx package ready, missing binary: ${missingBins.join(', ')}` };
  }
  return { available: true, note: `Ready via npx (${d.package})` };
}

export async function startDriverMcp(cfg, driverId, opts = {}) {
  const d = resolveDriverConfig(cfg, driverId);
  if (!d) throw new Error(`Unknown SuperQA driver "${driverId}". Available: ${Object.keys(DRIVER_CATALOG).join(', ')}`);

  if (d.launch?.kind === 'local-playwright') {
    const args = [PLAYWRIGHT_MCP_CLI, '--isolated', '--browser', opts.browser || cfg?.browser || 'chrome', '--image-responses', 'allow', '--timeout-action', '8000'];
    if (opts.headless) args.push('--headless');
    if (opts.outputDir) {
      fs.mkdirSync(opts.outputDir, { recursive: true });
      args.push('--output-dir', opts.outputDir);
    }
    if (opts.device === 'mobile') args.push('--mobile');
    else if (opts.device) args.push('--device', opts.device);
    else args.push('--viewport-size', opts.viewport || '1280x800');
    const client = await startStdioMcp({ command: process.execPath, args, cwd: opts.outputDir || APP_ROOT, closeTool: 'browser_close' });
    return { driver: d, ...client };
  }

  let command = d.command;
  let args = Array.isArray(d.args) ? [...d.args] : [];
  if (!command) {
    if (d.launch?.kind === 'npx') {
      command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      args = [...d.launch.args];
      if (d.id === 'dbhub' && opts.dsn) args.push('--dsn', opts.dsn);
    } else if (d.launch?.envHint && process.env[d.launch.envHint]) {
      const parts = process.env[d.launch.envHint].split(/\s+/).filter(Boolean);
      command = parts[0];
      args = parts.slice(1);
    } else if (d.launch?.defaultCmd && binaryExists(d.launch.defaultCmd)) {
      command = d.launch.defaultCmd;
      args = [...(d.launch.defaultArgs || [])];
    } else {
      throw new Error(`Driver "${d.id}" (${d.name}) is not configured yet. ${d.launch?.note || ''}`);
    }
  }

  const env = { ...(d.env || {}) };
  for (const key of d.launch?.envFrom || []) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (opts.env) Object.assign(env, opts.env);

  const client = await startStdioMcp({ command, args, env, cwd: opts.outputDir || APP_ROOT });
  return { driver: d, ...client };
}
