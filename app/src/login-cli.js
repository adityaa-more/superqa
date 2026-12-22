// `npm run login` CLI helper — manage app logins in app/logins.json without opening the web UI
// or echoing secrets into AI chat history.
//
// Usage:
//   npm run login -- list <url>
//   npm run login -- set <url> <NAME> <value>
//   npm run login -- forget <url> [NAME]
//   npm run login -- prompt <url> <NAME>   (hidden stdin prompt on interactive TTY)
import readline from 'node:readline';
import { forgetLogins, loginName, rememberLogins, savedLoginNames } from './logins.js';

const [, , cmd, rawUrl, rawName, rawVal] = process.argv;

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

if (!cmd || !rawUrl) {
  console.log(`Usage:
  npm run login -- list <url>
  npm run login -- set <url> <NAME> <value>
  npm run login -- prompt <url> <NAME>
  npm run login -- forget <url> [NAME]`);
  process.exit(0);
}

try { new URL(rawUrl); } catch { fail(`Invalid URL: ${rawUrl}`); }

if (cmd === 'list') {
  const names = savedLoginNames(rawUrl);
  console.log(names.length ? `Saved login names for ${new URL(rawUrl).origin}:\n  ${names.join(', ')}` : 'No saved logins for this origin.');
} else if (cmd === 'set') {
  const name = loginName(rawName);
  if (!name) fail('Provide a login name like PASSWORD, MPIN, OTP, or DB_PASS.');
  if (!rawVal) fail('Provide a value (or use "prompt" to enter it hidden).');
  rememberLogins(rawUrl, { [name]: rawVal });
  console.log(`Saved {{secret:${name}}} for ${new URL(rawUrl).origin} (value not echoed).`);
} else if (cmd === 'prompt') {
  const name = loginName(rawName);
  if (!name) fail('Provide a login name like PASSWORD, MPIN, OTP, or DB_PASS.');
  const val = await readHidden(`Enter value for {{secret:${name}}}: `);
  if (!val) fail('Cancelled (empty value).');
  rememberLogins(rawUrl, { [name]: val });
  console.log(`\nSaved {{secret:${name}}} for ${new URL(rawUrl).origin}.`);
} else if (cmd === 'forget') {
  const name = rawName ? loginName(rawName) : undefined;
  forgetLogins(rawUrl, name);
  console.log(name ? `Removed ${name} for ${new URL(rawUrl).origin}.` : `Removed all saved logins for ${new URL(rawUrl).origin}.`);
} else {
  fail(`Unknown command "${cmd}". Use list, set, prompt, or forget.`);
}

function readHidden(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(prompt);
    const onData = (ch) => {
      ch = String(ch);
      if (ch === '\n' || ch === '\r' || ch === '\u0004') {
        process.stdin.removeListener('data', onData);
      } else {
        process.stdout.clearLine?.(0);
        process.stdout.cursorTo?.(0);
        process.stdout.write(prompt + '*'.repeat(rl.line.length));
      }
    };
    process.stdin.on('data', onData);
    rl.question('', (answer) => { rl.close(); resolve(answer); });
  });
}
