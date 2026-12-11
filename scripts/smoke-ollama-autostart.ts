/**
 * Ollama autostart. Probe and spawn are injected, so this does not start a
 * real server and does not spend anything.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  autostartOllamaOnBoot,
  hubOllamaHealth,
  LOCAL_OLLAMA_HOST,
  ollamaAutostartFailure,
  resetOllamaAutostartForTests,
  restartOllamaServe,
  type ServeHandle,
} from '../src/modules/llm';

function expect(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function instantSleep(): Promise<void> {
  return Promise.resolve();
}

function handle(pid: number): ServeHandle {
  return {
    pid,
    unref() {},
    on() {},
  };
}

async function testDisabled() {
  resetOllamaAutostartForTests();
  let spawned = 0;
  const result = await autostartOllamaOnBoot({
    env: { JEWBOT_OLLAMA_AUTOSTART: '0' },
    hosts: () => [LOCAL_OLLAMA_HOST],
    sleep: instantSleep,
    probe: async () => ({ ok: false, models: [], error: 'down' }),
    spawnServe: () => {
      spawned += 1;
      return handle(1);
    },
    log: () => {},
  });
  expect(result.disabled === true, 'autostart disabled flag');
  expect(result.attempted === false, 'disabled autostart must not start serve');
  expect(spawned === 0, `spawned ${spawned} times while disabled`);
  expect(ollamaAutostartFailure() === null, `failure flag ${ollamaAutostartFailure()}`);
  expect(!String(result.reason || '').includes('autostart_failed'), result.reason || 'unexpected failure reason');
}

async function testSuccessAndHostsFile() {
  resetOllamaAutostartForTests();
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'jewbot-ollama-hosts-'));
  const savedHosts = process.env.JEWBOT_OLLAMA_HOSTS;
  const savedFile = process.env.JEWBOT_OLLAMA_HOSTS_FILE;
  const file = path.join(dir, 'ollama-hosts.json');
  await fs.promises.writeFile(
    file,
    JSON.stringify({
      hosts: [
        { name: 'lan', host: 'http://192.168.1.9:11434' },
        { name: 'paid', host: 'https://api.openai.com' },
        { name: 'local', host: 'http://127.0.0.1:11434' },
      ],
    }),
    'utf8',
  );
  delete process.env.JEWBOT_OLLAMA_HOSTS;
  process.env.JEWBOT_OLLAMA_HOSTS_FILE = file;
  const seen: string[] = [];
  const logs: string[] = [];
  let spawned = false;
  try {
    const result = await autostartOllamaOnBoot({
      env: {},
      sleep: instantSleep,
      pollIntervalMs: 2_000,
      pollBudgetMs: 30_000,
      probe: async (host) => {
        seen.push(host);
        if (host.includes('192.168.1.9')) return { ok: false, models: [], error: 'remote down' };
        if (!spawned) return { ok: false, models: [], error: 'down' };
        return { ok: true, models: ['qwen2.5-coder:7b'] };
      },
      spawnServe: () => {
        spawned = true;
        return handle(42);
      },
      log: (line) => logs.push(line),
    });
    expect(result.ok === true, `success result ${JSON.stringify(result)}`);
    expect(result.attempted === true, 'serve was started');
    expect(seen.includes(LOCAL_OLLAMA_HOST), `local was not probed ${seen.join(',')}`);
    expect(seen.some((host) => host.includes('192.168.1.9')), `lan host was not probed ${seen.join(',')}`);
    expect(!seen.some((host) => host.includes('openai.com')), `paid host was probed ${seen.join(',')}`);
    const line = logs.join('\n');
    expect(line.includes('OLLAMA_AUTOSTART_OK'), line || 'missing ok log');
    expect(line.includes('127.0.0.1:11434'), line);
    expect(line.includes('qwen2.5-coder:7b'), line);
    expect(ollamaAutostartFailure() === null, 'success cleared the failure flag');
  } finally {
    if (savedHosts === undefined) delete process.env.JEWBOT_OLLAMA_HOSTS;
    else process.env.JEWBOT_OLLAMA_HOSTS = savedHosts;
    if (savedFile === undefined) delete process.env.JEWBOT_OLLAMA_HOSTS_FILE;
    else process.env.JEWBOT_OLLAMA_HOSTS_FILE = savedFile;
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

async function testFailureDoesNotBlockBoot() {
  resetOllamaAutostartForTests();
  const savedHosts = process.env.JEWBOT_OLLAMA_HOSTS;
  const original = globalThis.fetch;
  process.env.JEWBOT_OLLAMA_HOSTS = 'local=http://127.0.0.1:11434';
  let continued = false;
  try {
    const result = await autostartOllamaOnBoot({
      env: {},
      hosts: () => [LOCAL_OLLAMA_HOST],
      sleep: instantSleep,
      pollIntervalMs: 2_000,
      pollBudgetMs: 4_000,
      probe: async () => ({ ok: false, models: [], error: 'down' }),
      spawnServe: () => handle(7),
      log: () => {},
    });
    continued = true;
    expect(result.ok === false, 'failed start is not ok');
    expect(result.attempted === true, 'failed start was attempted');
    expect(String(result.reason || '').includes('autostart_failed'), result.reason || 'missing autostart_failed');
    expect(ollamaAutostartFailure() === 'autostart_failed', `flag ${ollamaAutostartFailure()}`);
    globalThis.fetch = async () => {
      throw new Error('down');
    };
    const health = await hubOllamaHealth();
    expect(health.ok === false, 'ollama module stays down');
    expect((health.detail || '').includes('autostart_failed'), health.detail || 'missing health reason');
    expect(continued, 'boot continued after autostart failure');

    let threw = false;
    try {
      const thrown = await autostartOllamaOnBoot({
        env: {},
        hosts: () => [LOCAL_OLLAMA_HOST],
        sleep: instantSleep,
        probe: async () => ({ ok: false, models: [], error: 'down' }),
        spawnServe: () => {
          throw new Error('ollama missing');
        },
        log: () => {},
      });
      expect(String(thrown.reason || '').includes('autostart_failed'), thrown.reason || 'spawn throw reason');
      expect(thrown.ok === false, 'spawn throw is a failed start');
    } catch {
      threw = true;
    }
    expect(!threw, 'spawn failure must not throw out of boot');
  } finally {
    globalThis.fetch = original;
    if (savedHosts === undefined) delete process.env.JEWBOT_OLLAMA_HOSTS;
    else process.env.JEWBOT_OLLAMA_HOSTS = savedHosts;
    resetOllamaAutostartForTests();
  }
}

async function testRestart() {
  resetOllamaAutostartForTests();
  const stopped: Array<number | undefined> = [];
  const logs: string[] = [];
  let spawned = 0;
  const result = await restartOllamaServe({
    env: { JEWBOT_OLLAMA_AUTOSTART: '0' },
    hosts: () => [LOCAL_OLLAMA_HOST],
    sleep: instantSleep,
    pollIntervalMs: 2_000,
    pollBudgetMs: 2_000,
    probe: async () => ({ ok: true, models: ['qwen2.5-coder:7b'] }),
    spawnServe: () => {
      spawned += 1;
      return handle(99);
    },
    stopServe: (proc) => {
      stopped.push(proc?.pid);
    },
    log: (line) => logs.push(line),
  });
  expect(stopped.length === 1, `stop calls ${stopped.length}`);
  expect(spawned === 1, `restart spawns ${spawned}`);
  expect(result.ok === true, `restart ${JSON.stringify(result)}`);
  expect(logs.join('\n').includes('OLLAMA_AUTOSTART_OK'), logs.join('\n') || 'restart log');
  expect(ollamaAutostartFailure() === null, 'restart success clears the failure flag');
}

function testWiring() {
  const root = path.join(__dirname, '..');
  const main = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'src', 'preload', 'index.ts'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'src', 'renderer', 'renderer.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
  const autostart = fs.readFileSync(path.join(root, 'src', 'modules', 'llm', 'autostart.ts'), 'utf8');
  const autoAt = main.indexOf('await autostartOllamaOnBoot()');
  const bootAt = main.indexOf('await bootModules()');
  expect(autoAt >= 0 && bootAt >= 0 && autoAt < bootAt, 'autostart runs before module boot');
  expect(main.includes("ipcMain.handle('jewbot:ollamaRestart'"), 'main handles restart');
  expect(preload.includes('restartOllama'), 'preload exposes restartOllama');
  expect(preload.includes('jewbot:ollamaRestart'), 'preload calls the restart channel');
  expect(html.includes('Restart Ollama'), 'modules panel has the button');
  expect(html.includes('id="ollamaRestart"'), 'button id');
  expect(renderer.includes('restartOllama'), 'renderer calls restartOllama');
  expect(renderer.includes('refreshModules'), 'renderer refreshes module health');
  expect(autostart.includes('JEWBOT_OLLAMA_AUTOSTART'), 'env gate is in the autostart module');
  expect(autostart.includes('ollama.log'), 'serve logs to ollama.log');
  expect(autostart.includes('2_000') && autostart.includes('30_000'), 'poll is 2s up to 30s');
  expect(autostart.includes('OLLAMA_AUTOSTART_OK'), 'success log line');
  expect(autostart.includes('autostart_failed'), 'failure reason');
}

async function main() {
  await testDisabled();
  await testSuccessAndHostsFile();
  await testFailureDoesNotBlockBoot();
  await testRestart();
  testWiring();
  resetOllamaAutostartForTests();
  console.log('smoke-ollama-autostart: PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
