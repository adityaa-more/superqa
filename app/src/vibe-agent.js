// API-key mode: SuperQA runs the loop itself and asks an AI (Grok, OpenAI, Ollama...) for each step.
//   AI decides next step -> session guards and runs it in the browser -> repeat
// The browser, guard, evidence and run record live in session.js (shared with mcp-server.js).
import { createLlm } from './llm.js';
import { createSession, OWN_TOOLS, str } from './session.js';

export { validateInput } from './session.js';

export function startVibeRun(cfg, rawInput, { onUpdate = () => {}, interactive = true, log = () => {} } = {}) {
  let session;
  let pendingResolve = null;
  let stopped = false, paused = false, tookOver = false;
  const resumeWaiters = [];
  const abort = new AbortController();

  const waitForPerson = (pending) => new Promise((resolve) => {
    session.run.pending = pending; session.run.status = 'waiting'; session.touch();
    pendingResolve = resolve;
  });
  session = createSession(cfg, rawInput, { onUpdate, askPerson: interactive ? waitForPerson : null });
  const run = session.run;
  const limits = cfg.limits;

  const gate = async () => {
    while (paused && !stopped) await new Promise((r) => resumeWaiters.push(r));
  };

  async function main() {
    let finished = false;
    let limitHit = '';
    try {
      const llm = await createLlm(cfg.ai, { log });
      run.ai.model = llm.model;
      await session.start();
      const tools = [
        ...session.browserTools().map((t) => fn(t.name, t.description, t.inputSchema)),
        ...Object.entries(OWN_TOOLS).map(([name, t]) => fn(name, t.description, t.parameters)),
      ];
      const messages = [
        { role: 'system', content: session.rules() },
        { role: 'user', content: `Goal from the person:\n"""\n${run.goal}\n"""\n\nTarget URL: ${run.url}` },
      ];
      const deadline = Date.now() + limits.maxMinutes * 60000;
      let nudges = 0;

      for (let turn = 0; turn < limits.maxSteps && !finished; turn++) {
        await gate();
        if (stopped) break;
        if (tookOver) {
          messages.push({ role: 'user', content: 'Note: the person took control of the browser for a while and may have changed the page. Take a new browser_snapshot before acting.' });
          tookOver = false;
        }
        if (Date.now() > deadline) { limitHit = `time limit (${limits.maxMinutes} min)`; break; }
        if (run.usage.prompt + run.usage.completion > limits.maxTokens) { limitHit = `token budget (${limits.maxTokens})`; break; }

        const { message, usage } = await llm.chat({ messages: prune(messages), tools, signal: abort.signal });
        run.usage.calls++;
        run.usage.prompt += usage.prompt_tokens || 0;
        run.usage.completion += usage.completion_tokens || 0;

        const calls = message.tool_calls || [];
        messages.push(calls.length ? { role: 'assistant', content: message.content || '', tool_calls: calls } : { role: 'assistant', content: message.content || '' });
        if (message.content && message.content.trim()) session.addStep({ kind: 'think', label: str(session.guard.mask(message.content.trim()), 300) });

        if (!calls.length) {
          if (++nudges > 2) break;
          messages.push({ role: 'user', content: 'Continue the test using the tools. Record what you verified with record_check, then call finish.' });
          continue;
        }
        for (const call of calls) {
          if (paused) await gate();
          if (stopped) { messages.push({ role: 'tool', tool_call_id: call.id, content: 'Run stopped by the person.' }); continue; }
          let content;
          try {
            content = await session.exec(call.function.name, JSON.parse(call.function.arguments || '{}'));
          } catch (e) {
            content = `Error: ${session.guard.mask(e.message)}`;
            session.addStep({ kind: 'action', label: `${call.function.name} failed`, ok: false, error: str(content, 300) });
          }
          messages.push({ role: 'tool', tool_call_id: call.id, content });
          if (call.function.name === 'finish') finished = true;
        }
      }
    } catch (e) {
      if (!stopped) session.fail(e);
    }
    const note = !finished && !stopped && !run.error
      ? (limitHit ? `Stopped early: ${limitHit} reached.` : `Stopped early: step limit (${limits.maxSteps}) reached.`)
      : '';
    return session.close({ stopped, finished, note });
  }

  const done = main();

  return {
    run,
    done,
    stop() {
      stopped = true;
      abort.abort();
      if (pendingResolve) { const r = pendingResolve; pendingResolve = null; r('stop'); }
      resumeWaiters.splice(0).forEach((r) => r());
    },
    pause() {
      if (paused || run.endedAt) return;
      paused = true; run.status = 'paused'; session.touch();
    },
    resume() {
      if (!paused) return;
      paused = false; tookOver = true; run.status = 'running'; session.touch();
      resumeWaiters.splice(0).forEach((r) => r());
    },
    reply(answer) {
      if (!pendingResolve) return false;
      const r = pendingResolve; pendingResolve = null;
      run.pending = null; run.status = 'running'; session.touch();
      r(answer);
      return true;
    },
  };
}

// Keep tokens low: only the newest full page snapshot and the last few change lists go back to the AI.
function prune(messages) {
  const toolIdx = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
  const lastFull = [...toolIdx].reverse().find((i) => messages[i].content.includes('```yaml'));
  const recent = new Set(toolIdx.slice(-4));
  return messages.map((m, i) => {
    if (m.role !== 'tool') return m;
    let c = m.content;
    if (i !== lastFull) c = c.replace(/```yaml[\s\S]*?```/g, '[older page snapshot removed]');
    if (!recent.has(i)) c = c.replace(/```diff[\s\S]*?```/g, '[older change list removed]');
    return c === m.content ? m : { ...m, content: c };
  });
}

function fn(name, description, schema) {
  const parameters = { ...schema };
  delete parameters.$schema;
  return { type: 'function', function: { name, description: str(description, 1000), parameters } };
}
