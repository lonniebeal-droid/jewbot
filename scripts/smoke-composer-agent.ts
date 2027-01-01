/**
 * Composer review for multi-file agent edits.
 * Agent content edits are staged in the composer batch, reviewed per file and
 * per hunk, and written only by Apply accepted. Mocked Ollama. No network.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AgentLoop } from '../src/modules/agent';
import { ComposerBatch } from '../src/modules/composer';
import { ContextIndexer } from '../src/modules/context';
import { FileWorkspace } from '../src/modules/files';
import { defaultSshManager } from '../src/modules/ssh';
import { defaultTerminal } from '../src/modules/terminal';

function expect(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function expectThrow(fn: () => Promise<unknown>, re: RegExp, msg: string) {
  try {
    await fn();
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    expect(re.test(text), `${msg} (got: ${text})`);
    return;
  }
  throw new Error(`${msg} (did not throw)`);
}

function ndjson(content: string): string {
  return (
    JSON.stringify({ message: { role: 'assistant', content }, done: false }) +
    '\n' +
    JSON.stringify({ message: { role: 'assistant', content: '' }, done: true }) +
    '\n'
  );
}

const llm = { host: 'http://127.0.0.1:11434', model: 'test-model', allowPaidApis: false };

function scriptModel(script: string[], hosts: string[]) {
  let step = 0;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    hosts.push(String(input));
    const content = script[Math.min(step, script.length - 1)];
    step += 1;
    return new Response(ndjson(content), { status: 200 });
  };
}

function project(): { root: string; files: FileWorkspace; context: ContextIndexer } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jewbot-composer-agent-'));
  fs.writeFileSync(path.join(root, 'a.txt'), 'alpha\nbeta\ngamma\n');
  fs.writeFileSync(path.join(root, 'b.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(root, '.env'), 'API_KEY=original\n');
  return { root, files: new FileWorkspace(root), context: new ContextIndexer(root) };
}

function read(root: string, rel: string): string | null {
  const abs = path.join(root, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
}

async function testAgentStagesMultiFile() {
  const { root, files, context } = project();
  const batch = new ComposerBatch();
  const hosts: string[] = [];
  let cards = 0;
  scriptModel(
    [
      JSON.stringify({ tool: 'write_file', args: { path: 'a.txt', content: 'ALPHA\nbeta\nGAMMA\n', confirmed: true } }),
      JSON.stringify({ tool: 'apply_edit', args: { path: 'b.txt', search: 'two', replace: 'TWO', approved: true } }),
      JSON.stringify({ tool: 'write_file', args: { path: 'c.txt', content: 'brand new\n' } }),
      'FINAL: staged three files',
    ],
    hosts,
  );
  const agent = new AgentLoop({
    files,
    terminal: defaultTerminal,
    ssh: defaultSshManager,
    context,
    llm,
    maxSteps: 6,
    confirmEdit: async () => {
      cards += 1;
      return true;
    },
    stageComposerEdit: (req) => {
      batch.stageAgentEdit(req.path, req.original, req.proposed, req.created);
      return true;
    },
  });
  const result = await agent.run('change a, b, and add c');
  expect(result.status === 'done', `status ${result.status} ${result.blockReason ?? ''}`);
  const obs = result.steps.map((s) => s.observation || '').join('\n');
  expect((obs.match(/STAGED:/g) || []).length === 3, `three staged observations: ${obs}`);
  expect(cards === 0, `no single-file Accept card while composer review is on, got ${cards}`);
  expect(read(root, 'a.txt') === 'alpha\nbeta\ngamma\n', 'a.txt untouched while staged');
  expect(read(root, 'b.txt') === 'one\ntwo\n', 'b.txt untouched while staged');
  expect(read(root, 'c.txt') === null, 'c.txt not created while staged');
  expect(batch.files.map((f) => f.path).join() === 'a.txt,b.txt,c.txt', `staged ${batch.files.map((f) => f.path).join()}`);
  expect(batch.files.every((f) => f.source === 'agent'), 'entries marked as agent proposals');
  expect(batch.files[2].created === true, 'new file staged as created');
  expect(hosts.every((h) => h.startsWith('http://127.0.0.1:11434/')), `local hosts only: ${hosts.join()}`);

  // Per-hunk review on a.txt: accept the first hunk, reject the second.
  const a = batch.files[0];
  expect(a.hunks.length === 2, `a.txt hunks ${a.hunks.length}`);
  batch.acceptHunk(a.hunks[0].id);
  batch.rejectHunk(a.hunks[1].id);
  batch.acceptFile('b.txt');
  // c.txt stays pending, so it is not written.
  const applied = await batch.apply(files);
  expect(applied.written.join() === 'a.txt,b.txt', `written ${applied.written.join()}`);
  expect(read(root, 'a.txt') === 'ALPHA\nbeta\ngamma\n', `partial hunk apply: ${read(root, 'a.txt')}`);
  expect(read(root, 'b.txt') === 'one\nTWO\n', `b applied: ${read(root, 'b.txt')}`);
  expect(read(root, 'c.txt') === null, 'pending new file not written');

  const undone = await batch.undo(files);
  expect(undone.restored.length === 2, 'one undo covers the batch');
  expect(read(root, 'a.txt') === 'alpha\nbeta\ngamma\n', 'a restored');
  expect(read(root, 'b.txt') === 'one\ntwo\n', 'b restored');

  // Accept the new file and apply: it is created, and undo removes it again.
  batch.acceptFile('c.txt');
  await batch.apply(files);
  expect(read(root, 'c.txt') === 'brand new\n', 'accepted new file created');
  await batch.undo(files);
  expect(read(root, 'c.txt') === null, 'undo removes a file the batch created');
}

async function testRestageReplacesAndStaleGuard() {
  const { root, files, context } = project();
  const batch = new ComposerBatch();
  const hosts: string[] = [];
  scriptModel(
    [
      JSON.stringify({ tool: 'write_file', args: { path: 'a.txt', content: 'first\n' } }),
      JSON.stringify({ tool: 'write_file', args: { path: 'a.txt', content: 'second\n' } }),
      JSON.stringify({ tool: 'write_file', args: { path: 'b.txt', content: 'agent b\n' } }),
      'FINAL: done',
    ],
    hosts,
  );
  const agent = new AgentLoop({
    files,
    terminal: defaultTerminal,
    ssh: defaultSshManager,
    context,
    llm,
    maxSteps: 6,
    stageComposerEdit: (req) => {
      batch.stageAgentEdit(req.path, req.original, req.proposed, req.created);
      return true;
    },
  });
  await agent.run('edit a twice and b');
  expect(batch.files.filter((f) => f.path === 'a.txt').length === 1, 'restaging a path replaces the earlier proposal');
  batch.acceptFile('a.txt');
  batch.acceptFile('b.txt');
  expect(batch.composed('a.txt') === 'second\n', `latest proposal wins: ${batch.composed('a.txt')}`);

  // A human edits b.txt after it was staged. Apply must refuse and write nothing.
  fs.writeFileSync(path.join(root, 'b.txt'), 'human change\n');
  await expectThrow(() => batch.apply(files), /changed on disk after it was staged/, 'stale proposal refused');
  expect(read(root, 'a.txt') === 'alpha\nbeta\ngamma\n', 'stale batch wrote nothing, not even the fresh file');
  expect(read(root, 'b.txt') === 'human change\n', 'human edit kept');

  batch.clear();
  expect(batch.files.length === 0, 'clear drops staged files');
}

async function testGatesStayClosed() {
  const { root, files, context } = project();
  const batch = new ComposerBatch();
  const hosts: string[] = [];

  // Toggle off: stageComposerEdit returns false, so the old Accept card decides, and a reject writes nothing.
  let cards = 0;
  scriptModel([JSON.stringify({ tool: 'write_file', args: { path: 'a.txt', content: 'card\n' } }), 'FINAL: x'], hosts);
  const off = new AgentLoop({
    files,
    terminal: defaultTerminal,
    ssh: defaultSshManager,
    context,
    llm,
    maxSteps: 4,
    confirmEdit: async () => {
      cards += 1;
      return false;
    },
    stageComposerEdit: () => false,
  });
  const offResult = await off.run('edit a');
  expect(cards === 1, `toggle off uses the Accept card, got ${cards}`);
  expect(offResult.steps.some((s) => (s.observation || '').includes('REJECTED')), 'reject still rejects');
  expect(read(root, 'a.txt') === 'alpha\nbeta\ngamma\n', 'toggle off reject writes nothing');

  // No staging callback and no confirm: nothing is written (cascade / headless behavior).
  scriptModel([JSON.stringify({ tool: 'write_file', args: { path: 'a.txt', content: 'headless\n' } }), 'FINAL: x'], hosts);
  const bare = new AgentLoop({ files, terminal: defaultTerminal, ssh: defaultSshManager, context, llm, maxSteps: 4 });
  await bare.run('edit a');
  expect(read(root, 'a.txt') === 'alpha\nbeta\ngamma\n', 'no gate means no write');

  // Secret paths are never staged into the composer.
  let stagedSecret = 0;
  let secretCards = 0;
  scriptModel(
    [JSON.stringify({ tool: 'write_file', args: { path: '.env', content: 'API_KEY=changed\n', allowSecret: true } }), 'FINAL: x'],
    hosts,
  );
  const secret = new AgentLoop({
    files,
    terminal: defaultTerminal,
    ssh: defaultSshManager,
    context,
    llm,
    maxSteps: 4,
    confirmEdit: async () => {
      secretCards += 1;
      return false;
    },
    stageComposerEdit: (req) => {
      stagedSecret += 1;
      batch.stageAgentEdit(req.path, req.original, req.proposed, req.created);
      return true;
    },
  });
  await secret.run('edit env');
  expect(stagedSecret === 0, `secret path not staged, got ${stagedSecret}`);
  expect(secretCards <= 1, 'secret path keeps its own gate');
  expect(read(root, '.env') === 'API_KEY=original\n', 'secret file untouched');
  expect(batch.files.length === 0, 'composer holds no secret');

  // Deletes keep their own confirm gate and are not staged.
  let stagedDelete = 0;
  scriptModel([JSON.stringify({ tool: 'delete_file', args: { path: 'b.txt' } }), 'FINAL: x'], hosts);
  const del = new AgentLoop({
    files,
    terminal: defaultTerminal,
    ssh: defaultSshManager,
    context,
    llm,
    maxSteps: 4,
    confirmEdit: async () => false,
    stageComposerEdit: (req) => {
      stagedDelete += 1;
      batch.stageAgentEdit(req.path, req.original, req.proposed, req.created);
      return true;
    },
  });
  await del.run('delete b');
  expect(stagedDelete === 0, 'delete not staged');
  expect(read(root, 'b.txt') === 'one\ntwo\n', 'delete refused, file kept');
}

async function testHunkPositions() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jewbot-composer-pos-'));
  const files = new FileWorkspace(root);
  const cases: Array<[string, string, string]> = [
    ['append.txt', 'a\nb\n', 'a\nb\nc\n'],
    ['insert.txt', 'a\nb\nc\n', 'a\nx\nb\nc\n'],
    ['delete.txt', 'a\nb\nc\n', 'a\nc\n'],
    ['repeat.txt', 'a\nb\na\nb\n', 'a\nb\na\nB\n'],
    ['noeol.txt', 'a\nb', 'a\nB'],
    ['dropeol.txt', 'a\nb\n', 'a\nb'],
    ['new.txt', '', 'brand new\n'],
    ['crlf.txt', 'a\r\nb\r\n', 'a\r\nB\r\n'],
  ];
  for (const [name, original, proposed] of cases) {
    if (original !== '' || name !== 'new.txt') fs.writeFileSync(path.join(root, name), original);
    const batch = new ComposerBatch();
    batch.addFile(name, original, proposed, { created: name === 'new.txt' });
    batch.acceptFile(name);
    expect(batch.composed(name) === proposed, `${name} composed ${JSON.stringify(batch.composed(name))}`);
    await batch.apply(files);
    expect(read(root, name) === proposed, `${name} applied ${JSON.stringify(read(root, name))}`);
  }
}

async function main() {
  const original = globalThis.fetch;
  try {
    await testAgentStagesMultiFile();
    await testRestageReplacesAndStaleGuard();
    await testGatesStayClosed();
    await testHunkPositions();
  } finally {
    globalThis.fetch = original;
  }
  console.log('smoke-composer-agent: PASS');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
