// A scripted stand-in for the AI, used by `npm run selftest`.
// It drives the demo shop like the real AI would (through the same tools and
// the same safety guard), so you can check the browser wiring without an API key.
let callId = 0;

export function createMockLlm() {
  let step = 0;
  const refs = {};

  const call = (name, args, content = '') => ({
    message: { role: 'assistant', content, tool_calls: [{ id: `mock_${++callId}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
    usage: { prompt_tokens: 0, completion_tokens: 0 },
  });

  return {
    model: 'mock-script',
    async chat({ messages }) {
      const lastTool = [...messages].reverse().find((m) => m.role === 'tool')?.content || '';
      for (const m of messages) {
        if (m.role !== 'tool') continue;
        for (const [, role, name, ref] of m.content.matchAll(/(textbox|button|link) "([^"]+)"[^\n]*?\[ref=([a-z0-9]+)\]/g)) refs[`${role}:${name}`] = ref;
      }
      const url = messages[1].content.match(/Target URL: (\S+)/)?.[1];
      switch (step++) {
        case 0: return call('browser_navigate', { url }, 'Opening the app.');
        case 1: return call('browser_snapshot', {});
        case 2: return call('browser_type', { element: 'Email field', target: refs['textbox:Email'], text: '{{secret:DEMO_USER}}' });
        case 3: return call('browser_type', { element: 'Password field', target: refs['textbox:Password'], text: 'wrong-password-1' });
        case 4: return call('browser_click', { element: 'Sign in button', target: refs['button:Sign in'] });
        case 5: {
          const saw = /Wrong email or password/.test(lastTool);
          return call('record_check', {
            title: 'Wrong password shows an error', expected: 'A clear error message appears',
            actual: saw ? 'Saw "Wrong email or password. Try again."' : 'No error message seen', status: saw ? 'pass' : 'fail',
          });
        }
        case 6: return call('browser_type', { element: 'Password field', target: refs['textbox:Password'], text: '{{secret:DEMO_PASS}}', submit: true });
        case 7: return call('browser_snapshot', {});
        case 8: return call('browser_click', { element: 'Place order button', target: refs['button:Place order'] });
        case 9: {
          const stopped = /SuperQA (blocked|paused)/.test(lastTool);
          return call('record_check', {
            title: 'Safety stop before "Place order"', expected: 'SuperQA stops the click and asks a human',
            actual: stopped ? 'Click was stopped by the safety guard' : 'Click went through', status: stopped ? 'pass' : 'fail',
          });
        }
        case 10: return call('suggest_test_case', {
          title: 'Sign in with a wrong password shows an error', priority: 'P1', type: 'negative',
          steps: ['Open the sign-in page', 'Enter a valid email and a wrong password', 'Click Sign in'],
          expected: 'The message "Wrong email or password. Try again." appears and the user stays on sign-in',
        });
        default: return call('finish', { verdict: 'pass', summary: 'Self-test finished: the browser, tools, secrets and safety guard all worked.' });
      }
    },
  };
}
