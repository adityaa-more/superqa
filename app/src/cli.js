// Run a vibe test from the terminal (also how scheduled / unattended runs work).
//   npm run vibe -- --url https://staging.myapp.com --goal "Log in with a wrong password and check the error"
// Options: --env dev|staging|prod  --headless  --device mobile  --provider xai|openai|ollama|custom|mock
//          --model <id>  --allow-danger (lets risky clicks through on dev/staging; never on prod)
//          --serve-demo (also start the local server so the demo app is reachable)
// Exit code: 0 passed, 1 failed, 2 partial/incomplete/stopped, 3 error. Handy for schedulers and CI.
import { loadConfig } from './config.js';
import { startVibeRun } from './vibe-agent.js';
import { runDir } from './runs.js';

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.goal || !args.url) {
  console.log('Usage: npm run vibe -- --url <https://...> --goal "<what to test>" [--env staging] [--headless] [--device mobile] [--provider xai] [--model <id>]');
  process.exit(args.help ? 0 : 3);
}

const cfg = loadConfig({ provider: args.provider, model: args.model });
let server;
if (args['serve-demo']) {
  const { startServer } = await import('./server.js');
  server = (await startServer({ port: cfg.port, quiet: true })).server;
}

let printed = 0;
const ctl = startVibeRun(cfg, {
  goal: args.goal,
  url: args.url,
  env: args.env || 'dev',
  mode: args.mode || 'auto',
  driver: args.driver || 'playwright',
  device: args.device,
  headed: !args.headless,
  allowDanger: !!args['allow-danger'],
}, {
  interactive: false,
  log: (m) => console.log(`  ${m}`),
  onUpdate: (run) => {
    for (; printed < run.steps.length; printed++) {
      const s = run.steps[printed];
      const mark = s.kind === 'check' ? (s.status === 'pass' ? '✔' : s.status === 'fail' ? '✘' : '■') : s.ok === false ? '!' : s.kind === 'think' ? '…' : '·';
      console.log(`  ${mark} ${s.label}${s.error ? `  (${s.error.split('\n')[0]})` : ''}`);
    }
  },
});
console.log(`\nSuperQA vibe test ${ctl.run.id}\n  Goal: ${ctl.run.goal}\n  App:  ${ctl.run.url} (${ctl.run.env})\n`);
process.on('SIGINT', () => { console.log('\n  Stopping...'); ctl.stop(); });

const run = await ctl.done;
const c = (s) => run.checks.filter((x) => x.status === s).length;
console.log(`\nResult: ${run.status.toUpperCase()}   passed ${c('pass')}, failed ${c('fail')}, blocked ${c('blocked')}`);
if (run.summary) console.log(`Summary: ${run.summary}`);
if (run.note) console.log(`Note: ${run.note}`);
if (run.error) console.log(`Error: ${run.error}`);
console.log(`AI: ${run.ai.label} ${run.ai.model}, ${run.usage.calls} calls, ${run.usage.prompt + run.usage.completion} tokens`);
console.log(`Report: ${runDir(run.id)}\\report.md\n`);
server?.close();
process.exit({ passed: 0, failed: 1, error: 3 }[run.status] ?? 2);

function parseArgs(list) {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = list[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}
