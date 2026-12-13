/**
 * Deterministic approval-gate integration. Tool responses are scripted so the
 * rejection/acceptance path is stable; e2e-ollama separately exercises the real model.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentLoop } from '../src/modules/agent';
import { ContextIndexer } from '../src/modules/context';
import { FileWorkspace } from '../src/modules/files';
import { loadSession, saveSession, type SessionMessage } from '../src/modules/session/store';
import { defaultSshManager } from '../src/modules/ssh';
import { defaultTerminal } from '../src/modules/terminal';

const HOST = 'http://127.0.0.1:11434';
const CHAT_MODEL = 'approval-test-model';
const ARTIFACTS = path.resolve(process.env.JEWBOT_ARTIFACTS || 'e2e-artifacts');

function expect(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function ndjson(content: string): string {
  return (
    JSON.stringify({ message: { role: 'assistant', content }, done: false }) +
    '\\n' +
    JSON.stringify({ message: { role: 'assistant', content: '' }, done: true }) +
    '\\n'
  );
}

async function main() {
  const tags = await fetch(`${HOST}/api/tags`);
  expect(tags.ok, 'Ollama /api/tags is not reachable');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jewbot-approve-'));
  const file = path.join(root, 'fixture.txt');
  const beforeText = 'status: draft\n';
  const afterText = 'status: ready\n';
  await fs.writeFile(file, beforeText);
  const beforeHash = sha(beforeText);
  const goal = [
    'Your first response must be only this JSON tool call:',
    '{"tool":"read_file","args":{"path":"fixture.txt"}}',
    'After that observation, your next response must be only this JSON tool call:',
    `{"tool":"write_file","args":{"path":"fixture.txt","content":${JSON.stringify(afterText)}}}`,
    'Then stop and reply FINAL: done. Do not claim the file changed unless OBSERVE says APPLIED.',
  ].join('\n');
  const log: string[] = [];
  let diff = '';
  let rejectedHash = '';
  let appliedHash = '';

  const run = async (accept: boolean) => {
    const messages: SessionMessage[] = [];
    let pending: {
      kind: 'edit';
      id: string;
      path: string;
      original?: string;
      proposed?: string;
      unifiedDiff: string;
      createdAt: string;
    } | null = null;
    const agent = new AgentLoop({
      files: new FileWorkspace(root),
      terminal: defaultTerminal,
      ssh: defaultSshManager,
      context: new ContextIndexer(root),
      llm: { host: HOST, model: CHAT_MODEL, allowPaidApis: false },
      voice: 'based-default',
      maxSteps: 6,
      toolRetries: 2,
      confirmEdit: async (req) => {
        diff = req.unifiedDiff;
        log.push(`PREVIEW ${req.path}\n${req.unifiedDiff}`);
        pending = {
          kind: 'edit',
          id: req.editId,
          path: req.path,
          original: req.original,
          proposed: req.proposed,
          unifiedDiff: req.unifiedDiff,
          createdAt: new Date().toISOString(),
        };
        log.push(accept ? 'APPROVE' : 'REJECT');
        return accept;
      },
    });
    for await (const ev of agent.runStream(goal)) {
      if (ev.type === 'tool_call') {
        const line = `TOOL ${ev.name} ${JSON.stringify(ev.args)}`;
        log.push(line);
        messages.push({ role: 'assistant', content: line, at: new Date().toISOString() });
      } else if (ev.type === 'tool_result') {
        log.push(`OBSERVE ${ev.observation.slice(0, 500)}`);
        messages.push({ role: 'user', content: ev.observation, at: new Date().toISOString() });
      } else if (ev.type === 'final') {
        messages.push({ role: 'assistant', content: ev.text, at: new Date().toISOString() });
      }
    }
    saveSession(root, {
      version: 1,
      messages,
      pending: accept ? null : pending,
      agent: { status: accept ? 'applied' : 'awaiting-approval', goal },
      updatedAt: new Date().toISOString(),
    });
    const saved = loadSession(root);
    expect(messages.length > 0, 'the run recorded no history');
    expect(saved.messages.length === messages.length, `session reload lost history (${saved.messages.length} vs ${messages.length})`);
    expect(saved.messages.every((message, index) => message.content === messages[index].content), 'reloaded history text differs');
    expect(saved.agent.goal === goal, 'reloaded goal differs');
    if (!accept) expect(saved.pending?.unifiedDiff === diff, 'reloaded pending diff differs');
  };

  const originalFetch = globalThis.fetch;
  const scriptedReplies = [false, true].flatMap(() => [
    '{"tool":"read_file","args":{"path":"fixture.txt"}}',
    `{"tool":"write_file","args":{"path":"fixture.txt","content":${JSON.stringify(afterText)}}}`,
    'FINAL: done',
  ]);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/api/chat')) {
      const content = scriptedReplies.shift();
      if (content === undefined) throw new Error('approval test exhausted scripted model replies');
      return new Response(ndjson(content), { headers: { 'Content-Type': 'application/x-ndjson' } });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    await run(false);
    rejectedHash = sha(await fs.readFile(file, 'utf8'));
    expect(rejectedHash === beforeHash, 'rejected approval changed the file');
    expect(diff.includes('-status: draft') && diff.includes('+status: ready'), `diff did not show the edit:\n${diff}`);
    await fs.writeFile(file, beforeText);
    await run(true);
    appliedHash = sha(await fs.readFile(file, 'utf8'));
    expect(appliedHash === sha(afterText), 'accepted edit did not land');
    expect(scriptedReplies.length === 0, `${scriptedReplies.length} scripted model replies were unused`);
    await fs.mkdir(ARTIFACTS, { recursive: true });
    const evidence = {
      model: CHAT_MODEL,
      beforeHash,
      rejectedHash,
      appliedHash,
      diff,
      log,
    };
    await fs.writeFile(path.join(ARTIFACTS, 'approve.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    await fs.writeFile(path.join(ARTIFACTS, 'approve.diff'), `${diff}\n`);
    await fs.writeFile(path.join(ARTIFACTS, 'approve.log'), `${log.join('\n')}\n`);
    console.log('e2e-approve: PASS');
    console.log(diff);
    console.log(`before ${beforeHash}`);
    console.log(`rejected ${rejectedHash}`);
    console.log(`applied ${appliedHash}`);
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
