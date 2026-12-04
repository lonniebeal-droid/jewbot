/**
 * Gap fillers that do not need Ollama: Tailscale dial address, delete and
 * rename previews, session reload, and the desktop voice default.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentLoop } from '../src/modules/agent';
import { ContextIndexer } from '../src/modules/context';
import { FileWorkspace } from '../src/modules/files';
import { agentFlowVoice, personaSuffix } from '../src/modules/persona';
import { loadSession, saveSession } from '../src/modules/session/store';
import { sshDialHost } from '../src/modules/ssh/config';
import { mutationPreview } from '../src/modules/safety';
import { defaultSshManager } from '../src/modules/ssh';
import { defaultTerminal } from '../src/modules/terminal';

function expect(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function ndjson(content: string): string {
  return (
    JSON.stringify({ message: { role: 'assistant', content }, done: false }) +
    '\n' +
    JSON.stringify({ message: { role: 'assistant', content: '' }, done: true }) +
    '\n'
  );
}

async function main() {
  expect(sshDialHost({ host: '127.0.0.1', tailscale_ip: '100.64.0.2' }) === '100.64.0.2', 'tailscale address is the dial target');
  expect(sshDialHost({ host: '127.0.0.1' }) === '127.0.0.1', 'hosts without tailscale keep their host field');
  expect(mutationPreview('rm notes.txt')?.includes('Dry run'), 'plain rm previews');
  expect(mutationPreview('mv a.txt b.txt')?.includes('mv a.txt'), 'rename command previews');
  expect(mutationPreview('echo hi') === null, 'echo is not a mutation preview');
  expect(personaSuffix('/no/such/settings.json') === '', 'opt-in voice stays off without settings');
  expect(agentFlowVoice('/no/such/settings.json').includes('safety gate'), 'desktop flow defaults to the based voice');

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jewbot-unlimited-'));
  const settings = path.join(root, 'settings.json');
  await fs.writeFile(settings, JSON.stringify({ persona: 'off' }));
  expect(agentFlowVoice(settings) === '', 'persona off leaves the desktop voice empty');
  const files = new FileWorkspace(root);
  await fs.writeFile(path.join(root, 'keep.txt'), 'keep\n');
  const before = sha(await fs.readFile(path.join(root, 'keep.txt'), 'utf8'));
  const preview = await files.previewRemove('keep.txt');
  expect(preview.kind === 'delete' && preview.unifiedDiff.includes('-keep'), 'delete preview is a diff');
  expect(sha(await fs.readFile(path.join(root, 'keep.txt'), 'utf8')) === before, 'preview did not delete');
  let rejected = false;
  try {
    await files.applyRemove(preview, false);
  } catch {
    rejected = true;
  }
  expect(rejected, 'unconfirmed delete throws');
  expect(sha(await fs.readFile(path.join(root, 'keep.txt'), 'utf8')) === before, 'rejected delete leaves the file');

  const rename = await files.previewRename('keep.txt', 'kept.txt');
  expect(rename.kind === 'rename' && rename.unifiedDiff.includes('rename keep.txt -> kept.txt'), 'rename preview names both paths');
  expect(await fs.readFile(path.join(root, 'keep.txt'), 'utf8') === 'keep\n', 'rename preview did not move');
  await files.applyRename(rename, true);
  expect(await fs.readFile(path.join(root, 'kept.txt'), 'utf8') === 'keep\n', 'accepted rename moved the file');
  const undone = await files.undoEdit(rename.editId);
  expect(undone.action === 'restored', 'undo rename');
  expect(await fs.readFile(path.join(root, 'keep.txt'), 'utf8') === 'keep\n', 'undo put the file back');
  const removal = await files.previewRemove('keep.txt');
  await files.applyRemove(removal, true);
  let gone = false;
  try {
    await fs.stat(path.join(root, 'keep.txt'));
  } catch {
    gone = true;
  }
  expect(gone, 'accepted delete removed the file');
  await files.undoEdit(removal.editId);
  expect(await fs.readFile(path.join(root, 'keep.txt'), 'utf8') === 'keep\n', 'undo delete restored the bytes');
  let blockedRename = false;
  try {
    await files.previewRename('keep.txt', '.git/keep.txt');
  } catch (err) {
    blockedRename = /Refusing to rename/.test(err instanceof Error ? err.message : String(err));
  }
  expect(blockedRename, 'rename into .git is refused');

  saveSession(root, {
    version: 1,
    messages: [{ role: 'user', content: 'edit keep.txt', at: '2026-12-04T00:00:00.000Z' }],
    pending: {
      kind: 'edit',
      id: preview.editId,
      path: 'keep.txt',
      original: 'keep\n',
      proposed: 'kept\n',
      unifiedDiff: preview.unifiedDiff,
      createdAt: '2026-12-04T00:00:00.000Z',
    },
    agent: { status: 'awaiting-approval', goal: 'edit keep.txt' },
    updatedAt: '2026-12-04T00:00:00.000Z',
  });
  const loaded = loadSession(root);
  expect(loaded.messages[0].content === 'edit keep.txt', 'reloaded history');
  expect(loaded.pending?.path === 'keep.txt' && loaded.agent.goal === 'edit keep.txt', 'reloaded pending approval and goal');

  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(ndjson('{"tool":"delete_file","args":{"path":"keep.txt"}}'), { status: 200 });
  try {
    const agent = new AgentLoop({
      files,
      terminal: defaultTerminal,
      ssh: defaultSshManager,
      context: new ContextIndexer(root),
      llm: { host: 'http://127.0.0.1:11434', model: 'test', allowPaidApis: false },
      maxSteps: 1,
      confirmEdit: async () => false,
    });
    const result = await agent.run('delete keep.txt');
    const observation = result.steps.map((step) => step.observation || '').join('\n');
    expect(observation.includes('REJECTED'), observation);
    expect(await fs.readFile(path.join(root, 'keep.txt'), 'utf8') === 'keep\n', 'agent reject left the file');
    globalThis.fetch = async () => new Response(ndjson('{"tool":"remote_read","args":{"host":"pi","root":"/srv","path":".env"}}'), { status: 200 });
    const ssh = {
      clientFor: () => ({
        sftp(cb: (err: Error | undefined, sftp: unknown) => void) {
          cb(undefined, {
            readdir(_p: string, done: (err?: Error) => void) { done(); },
            readFile(_p: string, done: (err: Error | undefined, data?: Buffer) => void) { done(undefined, Buffer.from('SECRET=1\n')); },
            writeFile(_p: string, _d: Buffer, done: (err?: Error) => void) { done(); },
            stat(_p: string, done: (err?: Error) => void) { done(new Error('no such file')); },
          });
        },
      }),
    };
    const remoteAgent = new AgentLoop({
      files,
      terminal: defaultTerminal,
      ssh: ssh as unknown as typeof defaultSshManager,
      context: new ContextIndexer(root),
      llm: { host: 'http://127.0.0.1:11434', model: 'test', allowPaidApis: false },
      maxSteps: 1,
    });
    const remote = await remoteAgent.run('read the remote env');
    const remoteObs = remote.steps.map((step) => step.observation || '').join('\n');
    expect(remoteObs.includes('REFUSED'), remoteObs);
    expect(!remoteObs.includes('SECRET=1'), 'secret bytes were returned');
  } finally {
    globalThis.fetch = original;
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log('smoke-unlimited: PASS');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
