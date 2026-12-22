// `npm run hunt -- --url <url> [--mode auto|low|high|max] [--goal "..."] [--env dev|staging] [--headless]`
// Thin CLI wrapper around cli.js / session.js using the exact same Bug Hunter modes.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const readFlag = (name, def = '') => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};

const url = readFlag('url');
if (!url) {
  console.log('Usage: npm run hunt -- --url <url> [--mode auto|low|high|max] [--goal "..."] [--env dev|staging] [--headless]');
  process.exit(0);
}
const mode = readFlag('mode', 'auto');
const env = readFlag('env', 'dev');
const goal = readFlag('goal', `Bug Hunter (${mode}): verify core flows and probe real defects on ${url}`);
const driver = readFlag('driver', 'playwright');
const pass = [path.join(HERE, 'cli.js'), '--url', url, '--env', env, '--mode', mode, '--driver', driver, '--goal', goal];
if (argv.includes('--headless')) pass.push('--headless');
if (argv.includes('--serve-demo')) pass.push('--serve-demo');
const prov = readFlag('provider');
if (prov) pass.push('--provider', prov);

const r = spawnSync(process.execPath, pass, { stdio: 'inherit' });
process.exit(r.status ?? 1);
