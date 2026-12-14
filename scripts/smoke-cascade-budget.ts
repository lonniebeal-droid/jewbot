/**
 * Per-task cascade budget. A task with max_steps 30 runs all 30 steps and
 * finishes, instead of failing at the old 8-step cap. A task with no budget
 * uses the env default, then the built-in 8 / 180s. Fetch is mocked. No paid APIs.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CascadeRunner } from '../src/modules/cascade';
import { ContextIndexer } from '../src/modules/context';
import { FileWorkspace } from '../src/modules/files';
import { OllamaConfig } from '../src/modules/llm';
import { SshManager } from '../src/modules/ssh';
import { TerminalSession } from '../src/modules/terminal';

const localCfg: OllamaConfig = {
  host: 'http://127.0.0.1:11434',
  model: 'test-model',
  allowPaidApis: false,
};

function expect(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function ndjson(content: string): string {
  return (
    JSON.stringify({ message: { role: 'assistant', content }, done: false }) +
    '\n' +
    JSON.stringify({ message: { role: 'assistant', content: '' }, done: true }) +
    '\n'
  );
}

function taskId(hex: string): string {
  return `task_${hex.repeat(16)}`;
}

async function withRoot(fn: (root: string) => Promise<void>): Promise<void> {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'jewbot-budget-'));
  const savedSteps = process.env.JEWBOT_CASCADE_MAX_STEPS;
  const savedWall = process.env.JEWBOT_CASCADE_MAX_MS;
  try {
    await fs.promises.writeFile(path.join(root, 'README.md'), '# budget\n');
    await fn(root);
  } finally {
    if (savedSteps === undefined) delete process.env.JEWBOT_CASCADE_MAX_STEPS;
    else process.env.JEWBOT_CASCADE_MAX_STEPS = savedSteps;
    if (savedWall === undefined) delete process.env.JEWBOT_CASCADE_MAX_MS;
    else process.env.JEWBOT_CASCADE_MAX_MS = savedWall;
    await fs.promises.rm(root, { recursive: true, force: true });
  }
}

function runner(root: string): CascadeRunner {
  return new CascadeRunner({
    projectRoot: root,
    files: new FileWorkspace(root),
    terminal: new TerminalSession(),
    ssh: new SshManager({
      autoload: false,
      hostsPath: path.join(root, 'hosts.json'),
      knownHostsPath: path.join(root, 'known_hosts.json'),
    }),
    context: new ContextIndexer(root),
    llm: localCfg,
  });
}

async function writeQueue(root: string, tasks: unknown[]): Promise<void> {
  const dir = path.join(root, '.jewbot');
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(
    path.join(dir, 'cascade.json'),
    JSON.stringify({ version: 1, tasks }, null, 2) + '\n',
    'utf8',
  );
}

function baseTask(id: string, title: string, prompt: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title,
    prompt,
    status: 'pending',
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    ...extra,
  };
}

async function testPerTaskOverridesEnvCap() {
  await withRoot(async (root) => {
    process.env.JEWBOT_CASCADE_MAX_STEPS = '3';
    delete process.env.JEWBOT_CASCADE_MAX_MS;
    const longId = taskId('ab');
    const shortId = taskId('cd');
    await writeQueue(root, [
      baseTask(longId, 'Long lane', 'LONG_LANE keep going', { max_steps: 30, max_wall_time_sec: 900 }),
      baseTask(shortId, 'Env cap', 'TASK_ENV_CAP never finish'),
    ]);
    const original = globalThis.fetch;
    let longCalls = 0;
    let envCalls = 0;
    globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages?: Array<{ content?: string }> };
      const blob = JSON.stringify(body.messages ?? []);
      if (blob.includes('LONG_LANE')) {
        longCalls += 1;
        const observes = (body.messages ?? []).filter((message) => (message.content || '').startsWith('OBSERVE:')).length;
        if (observes >= 29) return new Response(ndjson('FINAL: long lane finished'), { status: 200 });
        return new Response(ndjson(JSON.stringify({ tool: 'get_project_summary', args: {} })), { status: 200 });
      }
      if (blob.includes('TASK_ENV_CAP')) {
        envCalls += 1;
        return new Response(ndjson('still thinking'), { status: 200 });
      }
      return new Response(ndjson('FINAL: unused'), { status: 200 });
    };
    try {
      const cascade = runner(root);
      await cascade.start();
      const tasks = cascade.list();
      const longTask = tasks.find((task) => task.id === longId);
      const envTask = tasks.find((task) => task.id === shortId);
      expect(!!longTask && !!envTask, 'both tasks loaded');
      expect(longCalls === 30, `long lane stopped at ${longCalls} model calls, wanted 30`);
      expect(longTask.status === 'done', `long lane ${longTask.status} ${longTask.reason || ''}`);
      expect(!(longTask.reason || '').includes('max steps'), longTask.reason || 'long lane was capped');
      expect(longTask.max_steps === 30, `stored max_steps ${longTask.max_steps}`);
      expect(longTask.max_wall_time_sec === 900, `stored wall ${longTask.max_wall_time_sec}`);
      const longReceipt = fs.readFileSync(path.join(root, longTask.receipt || ''), 'utf8');
      expect(longReceipt.includes('max_steps: 30 (per-task override)'), longReceipt);
      expect(longReceipt.includes('max_wall_time_sec: 900 (per-task override)'), longReceipt);
      const stepHeads = longReceipt.match(/### Step \d+/g) || [];
      expect(stepHeads.length === 30, `receipt recorded ${stepHeads.length} steps, wanted 30`);
      expect(stepHeads[29] === '### Step 30', stepHeads[29] || 'missing step 30');
      expect(envCalls === 3, `env fallback ran ${envCalls} calls, wanted 3`);
      expect(envTask.status === 'failed', `env task ${envTask.status} ${envTask.reason || ''}`);
      expect((envTask.reason || '').includes('max steps'), envTask.reason || 'env cap reason');
      const envReceipt = fs.readFileSync(path.join(root, envTask.receipt || ''), 'utf8');
      expect(envReceipt.includes('max_steps: 3 (default)'), envReceipt);
      expect(envReceipt.includes('max_wall_time_sec: 180 (default)'), envReceipt);
      const saved = JSON.parse(fs.readFileSync(path.join(root, '.jewbot', 'cascade.json'), 'utf8')) as {
        tasks: Array<{ id: string; max_steps?: number }>;
      };
      expect(saved.tasks.find((task) => task.id === longId)?.max_steps === 30, 'queue file kept max_steps');
    } finally {
      globalThis.fetch = original;
    }
  });
}

async function testBuiltinDefaultWhenEnvAbsent() {
  await withRoot(async (root) => {
    delete process.env.JEWBOT_CASCADE_MAX_STEPS;
    delete process.env.JEWBOT_CASCADE_MAX_MS;
    const id = taskId('ef');
    await writeQueue(root, [baseTask(id, 'Builtin', 'TASK_BUILTIN never finish')]);
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      const blob = String(init?.body);
      if (blob.includes('TASK_BUILTIN')) {
        calls += 1;
        return new Response(ndjson('still thinking'), { status: 200 });
      }
      return new Response(ndjson('FINAL: unused'), { status: 200 });
    };
    try {
      const cascade = runner(root);
      expect(cascade.snapshot().maxSteps === 8, `runner default steps ${cascade.snapshot().maxSteps}`);
      expect(cascade.snapshot().maxWallMs === 180_000, `runner default wall ${cascade.snapshot().maxWallMs}`);
      await cascade.start();
      const task = cascade.list()[0];
      expect(calls === 8, `builtin default ran ${calls} calls, wanted 8`);
      expect(task.status === 'failed', `builtin ${task.status} ${task.reason || ''}`);
      expect((task.reason || '').includes('max steps'), task.reason || 'builtin reason');
      const receipt = fs.readFileSync(path.join(root, task.receipt || ''), 'utf8');
      expect(receipt.includes('max_steps: 8 (default)'), receipt);
      expect(receipt.includes('max_wall_time_sec: 180 (default)'), receipt);
      expect(task.max_steps === undefined, 'absent field stayed absent');
    } finally {
      globalThis.fetch = original;
    }
  });
}

async function main() {
  await testPerTaskOverridesEnvCap();
  await testBuiltinDefaultWhenEnvAbsent();
  console.log('smoke-cascade-budget: PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
