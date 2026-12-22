// Generic stdio MCP client launcher used by every SuperQA driver adapter.
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export async function startStdioMcp({ command, args = [], env, cwd, name = 'superqa', version = '0.3.0', closeTool = null }) {
  if (cwd) fs.mkdirSync(cwd, { recursive: true });
  const mergedEnv = env ? { ...process.env, ...env } : process.env;
  const transport = new StdioClientTransport({ command, args, cwd, env: mergedEnv, stderr: 'pipe' });
  let stderrTail = '';
  transport.stderr?.on('data', (d) => { stderrTail = (stderrTail + d.toString()).slice(-4000); });

  const client = new Client({ name, version });
  await client.connect(transport);
  const { tools = [] } = await client.listTools();

  return {
    tools,
    stderr: () => stderrTail,
    async call(toolName, toolArgs = {}) {
      const res = await client.callTool({ name: toolName, arguments: toolArgs });
      return normaliseResult(res);
    },
    async close() {
      if (closeTool) {
        try { await client.callTool({ name: closeTool, arguments: {} }); } catch { /* already closed */ }
      }
      try { await client.close(); } catch { /* ignore */ }
    },
  };
}

export function normaliseResult(res) {
  const text = [];
  const images = [];
  for (const part of res?.content || []) {
    if (part.type === 'text') text.push(part.text);
    else if (part.type === 'image') images.push({ data: part.data, mimeType: part.mimeType || 'image/png' });
  }
  return {
    text: text.join('\n'),
    images,
    structuredContent: res?.structuredContent,
    isError: !!res?.isError,
  };
}
