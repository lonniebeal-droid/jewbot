/**
 * Terminal command approval smoke.
 * Agent commands (run_terminal, ssh_exec) wait for the owner unless allowlisted.
 * Destructive commands keep their own gate, and the allowlist never skips it.
 * Headless/cascade-style loops (no approveCommand) keep the old behavior.
 * No network, no paid APIs. SSH is a stub.
 */
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { AgentLoop, CommandApprovalDecision, CommandApprovalRequest } from '../src/modules/agent';
import { ContextIndexer } from '../src/modules/context';
import { FileWorkspace } from '../src/modules/files';
import { defaultSshManager } from '../src/modules/ssh';
import { TerminalSession } from '../src/modules/terminal';
import {
  checkAllowlist,
  DEFAULT_ALLOWLIST,
  loadTerminalApproval,
  saveTerminalApproval,
  suggestPrefix,
  terminalApprovalPath,
} from '../src/modules/terminal-approval';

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

function scriptFetch(script: string[]): () => void {
  let step = 0;
  globalThis.fetch = (async () => {
    const content = script[Math.min(step, script.length - 1)];
    step += 1;
    return new Response(ndjson(content), { status: 200 });
  }) as typeof fetch;
  return () => undefined;
}

function tool(name: string, args: Record<string, unknown>): string {
  return JSON.stringify({ tool: name, args });
}

function testMatcher() {
  const list = DEFAULT_ALLOWLIST;
  const yes = [
    'ls',
    'ls -la src',
    'pwd',
    'cat README.md',
    'git status',
    'git status --short',
    'git diff HEAD~1',
    'git log --oneline -5',
    'ls | cat',
    'git status && git diff',
    'ls; pwd',
    'cat "a;b.txt"',
    "cat 'x && y'",
  ];
  for (const cmd of yes) expect(checkAllowlist(cmd, list).allowed, 'should be allowlisted: ' + cmd);

  const no: Array<[string, string]> = [
    ['ls; rm -rf x', 'chained destructive'],
    ['ls && touch owned', 'chained write'],
    ['ls || curl example.com', 'or chain'],
    ['ls | sh', 'pipe to shell'],
    ['cat $(whoami)', 'substitution'],
    ['cat ' + String.fromCharCode(96) + 'whoami' + String.fromCharCode(96), 'backticks'],
    ['echo "$(ls)"', 'substitution in double quotes'],
    ['ls\nrm -rf x', 'newline chain'],
    ['ls & sleep 5', 'background'],
    ['ls > out.txt', 'redirect'],
    ['cat < /etc/passwd', 'input redirect'],
    ['echo hi', 'not listed'],
    ['lsof', 'prefix must end on a token'],
    ['sudo ls', 'wrapper'],
    ['FOO=1 ls', 'env assignment'],
    ['/bin/ls', 'path to binary'],
    ['git -c core.pager=touch status', 'git -c'],
    ['git diff --output=owned.txt', 'git diff --output'],
    ['git log --ext-diff', 'git ext diff'],
    ['git push', 'git write'],
    ['(ls)', 'subshell'],
    ['rm file.txt', 'mutation'],
    ['mv a b', 'mutation'],
    ['ls; rm -rf /', 'destructive'],
    ['cat "unclosed', 'unbalanced quote'],
    ['diff <(ls) <(ls)', 'process substitution'],
  ];
  for (const [cmd, why] of no) expect(!checkAllowlist(cmd, list).allowed, 'must not be allowlisted (' + why + '): ' + cmd);

  // Owner exact entry for a whole chained command is honored, unless destructive.
  const chained = [{ match: 'exact' as const, value: 'echo a && echo b' }];
  expect(checkAllowlist('echo a && echo b', chained).allowed, 'exact chained entry');
  expect(!checkAllowlist('echo a && echo c', chained).allowed, 'exact chained entry is exact');
  expect(!checkAllowlist('ls; rm -rf x', [{ match: 'exact', value: 'ls; rm -rf x' }]).allowed, 'exact never bypasses destructive');
  expect(suggestPrefix('git log --oneline') === 'git log', 'suggest git prefix');
  expect(suggestPrefix('npm test -- --watch') === 'npm', 'suggest prefix');
}

async function testStore(root: string) {
  const fresh = loadTerminalApproval(root);
  expect(fresh.enabled === true, 'default on');
  expect(fresh.allowlist.length === DEFAULT_ALLOWLIST.length, 'default allowlist');
  saveTerminalApproval(root, { enabled: false, allowlist: [{ match: 'prefix', value: 'echo' }] });
  const saved = loadTerminalApproval(root);
  expect(saved.enabled === false && saved.allowlist[0].value === 'echo', 'round trip');
  expect(terminalApprovalPath(root).endsWith(path.join('.jewbot', 'terminal-approval.json')), 'path under .jewbot');
  await fs.writeFile(terminalApprovalPath(root), '{not json');
  const broken = loadTerminalApproval(root);
  expect(broken.enabled === true && broken.allowlist.length === 0, 'corrupt file keeps approval on with empty allowlist');
  await fs.rm(terminalApprovalPath(root));
}

interface Harness {
  approvals: CommandApprovalRequest[];
  destructive: string[];
}

async function runAgent(
  root: string,
  script: string[],
  opts: {
    decide?: (req: CommandApprovalRequest) => CommandApprovalDecision;
    desktop?: boolean;
    destructiveOk?: boolean;
    ssh?: unknown;
  },
): Promise<{ obs: string; h: Harness }> {
  scriptFetch(script);
  const h: Harness = { approvals: [], destructive: [] };
  const agent = new AgentLoop({
    files: new FileWorkspace(root),
    terminal: new TerminalSession(),
    ssh: (opts.ssh ?? defaultSshManager) as typeof defaultSshManager,
    context: new ContextIndexer(root),
    llm: { host: 'http://127.0.0.1:11434', model: 'test-model', allowPaidApis: false },
    maxSteps: 4,
    confirmDestructive: async (req) => {
      h.destructive.push(req.command);
      return opts.destructiveOk === true;
    },
    approveCommand:
      opts.desktop === false
        ? undefined
        : async (req) => {
            h.approvals.push(req);
            return opts.decide ? opts.decide(req) : { action: 'deny' };
          },
  });
  const result = await agent.run('do the thing');
  return { obs: result.steps.map((s) => s.observation || '').join('\n'), h };
}

function stubSsh(calls: string[]) {
  return {
    listSessions: () => [{ sessionId: 's1', name: 'pi', host: '100.64.0.9', port: 22, username: 'lonnie', fingerprint: 'x', connectedAt: '' }],
    listHosts: () => [],
    exec: async (host: string, command: string) => {
      calls.push(host + ':' + command);
      return { host, exitCode: 0, stdout: 'ssh-ran ' + command, stderr: '', killed: false, truncated: false, timedOut: false };
    },
  };
}

async function main() {
  const original = globalThis.fetch;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jewbot-approval-'));
  process.env.JEWBOT_TERMINAL_BACKEND = 'child_process';
  try {
    testMatcher();
    await testStore(root);

    // 1. Non-allowlisted local command asks; Run once executes.
    let r = await runAgent(root, [tool('run_terminal', { command: 'echo once-ok', reason: 'check output' }), 'FINAL: done'], {
      decide: () => ({ action: 'run_once' }),
    });
    expect(r.h.approvals.length === 1, 'card shown once, got ' + r.h.approvals.length);
    const card = r.h.approvals[0];
    expect(card.command === 'echo once-ok', 'card command');
    expect(card.cwd === root, 'card cwd ' + card.cwd);
    expect(card.host === 'local', 'card host ' + card.host);
    expect(card.reason === 'check output', 'card reason ' + card.reason);
    expect(r.obs.includes('once-ok'), 'run once executed: ' + r.obs);

    // 2. Allowlisted command runs without a card.
    r = await runAgent(root, [tool('run_terminal', { command: 'ls' }), 'FINAL: done'], {});
    expect(r.h.approvals.length === 0, 'allowlisted ls shows no card');
    expect(r.obs.includes('exit_code: 0'), 'ls ran: ' + r.obs);

    // 3. Deny with a note: not executed, note goes back to the agent.
    const marker = path.join(root, 'denied-marker');
    r = await runAgent(root, [tool('run_terminal', { command: 'touch denied-marker' }), 'FINAL: done'], {
      decide: () => ({ action: 'deny', note: 'use write_file instead' }),
    });
    expect(r.obs.includes('DENIED') && r.obs.includes('use write_file instead'), 'deny note: ' + r.obs);
    expect(!(await fs.stat(marker).then(() => true, () => false)), 'denied command did not run');

    // 4. Always allow prefix persists and skips the next card.
    r = await runAgent(root, [tool('run_terminal', { command: 'echo first' }), 'FINAL: done'], {
      decide: () => ({ action: 'always_prefix', prefix: 'echo' }),
    });
    expect(r.h.approvals.length === 1 && r.obs.includes('first'), 'always prefix ran');
    let stored = loadTerminalApproval(root);
    expect(stored.allowlist.some((e) => e.match === 'prefix' && e.value === 'echo'), 'prefix saved');
    r = await runAgent(root, [tool('run_terminal', { command: 'echo second' }), 'FINAL: done'], {});
    expect(r.h.approvals.length === 0 && r.obs.includes('second'), 'saved prefix skips card');
    r = await runAgent(root, [tool('run_terminal', { command: 'echo third; touch chained-marker' }), 'FINAL: done'], {});
    expect(r.h.approvals.length === 1, 'chained command with unlisted part still asks');

    // 5. Always allow exact.
    r = await runAgent(root, [tool('run_terminal', { command: 'printf exact-ok' }), 'FINAL: done'], {
      decide: () => ({ action: 'always_exact' }),
    });
    stored = loadTerminalApproval(root);
    expect(stored.allowlist.some((e) => e.match === 'exact' && e.value === 'printf exact-ok'), 'exact saved');
    r = await runAgent(root, [tool('run_terminal', { command: 'printf exact-ok' }), 'FINAL: done'], {});
    expect(r.h.approvals.length === 0 && r.obs.includes('exact-ok'), 'exact entry skips card');
    r = await runAgent(root, [tool('run_terminal', { command: 'printf exact-other' }), 'FINAL: done'], {});
    expect(r.h.approvals.length === 1, 'exact entry does not cover other args');

    // 6. Destructive command: allowlisted or not, the hard gate still runs and the approval card does not replace it.
    saveTerminalApproval(root, { enabled: true, allowlist: [...DEFAULT_ALLOWLIST, { match: 'prefix', value: 'rm' }] });
    const victim = path.join(root, 'victim');
    await fs.mkdir(victim);
    r = await runAgent(root, [tool('run_terminal', { command: 'rm -rf victim' }), 'FINAL: done'], { destructiveOk: false });
    expect(r.h.destructive.length === 1, 'destructive gate asked');
    expect(r.h.approvals.length === 0, 'destructive uses its own dialog');
    expect(await fs.stat(victim).then(() => true, () => false), 'declined destructive did not run');
    r = await runAgent(root, [tool('run_terminal', { command: 'ls; rm -rf victim' }), 'FINAL: done'], { destructiveOk: false });
    expect(r.h.destructive.length === 1, 'chained destructive gate asked');
    expect(await fs.stat(victim).then(() => true, () => false), 'chained destructive did not run');
    saveTerminalApproval(root, { enabled: true, allowlist: DEFAULT_ALLOWLIST });

    // 7. Setting off restores destructive-only behavior.
    saveTerminalApproval(root, { enabled: false, allowlist: DEFAULT_ALLOWLIST });
    r = await runAgent(root, [tool('run_terminal', { command: 'echo legacy-ok' }), 'FINAL: done'], {});
    expect(r.h.approvals.length === 0 && r.obs.includes('legacy-ok'), 'feature off runs without card');
    await fs.mkdir(victim, { recursive: true });
    r = await runAgent(root, [tool('run_terminal', { command: 'rm -rf victim' }), 'FINAL: done'], { destructiveOk: false });
    expect(r.h.destructive.length === 1, 'feature off keeps destructive gate');
    saveTerminalApproval(root, { enabled: true, allowlist: DEFAULT_ALLOWLIST });

    // 8. Headless / cascade style: no approveCommand, non-destructive runs as before.
    r = await runAgent(root, [tool('run_terminal', { command: 'echo headless-ok' }), 'FINAL: done'], { desktop: false });
    expect(r.obs.includes('headless-ok'), 'headless non-destructive runs: ' + r.obs);
    r = await runAgent(root, [tool('run_terminal', { command: 'rm -rf victim' }), 'FINAL: done'], { desktop: false, destructiveOk: false });
    expect(r.h.destructive.length === 1 && (await fs.stat(victim).then(() => true, () => false)), 'headless destructive still gated');

    // 9. SSH exec goes through the same card with the SSH target as host.
    const calls: string[] = [];
    const ssh = stubSsh(calls);
    r = await runAgent(root, [tool('ssh_exec', { host: 'pi', command: 'uname -a', reason: 'see kernel' }), 'FINAL: done'], {
      ssh,
      decide: () => ({ action: 'deny', note: 'not now' }),
    });
    expect(r.h.approvals.length === 1, 'ssh card shown');
    expect(r.h.approvals[0].host === 'ssh:pi (lonnie@100.64.0.9:22)', 'ssh host label ' + r.h.approvals[0].host);
    expect(r.h.approvals[0].cwd.includes('pi'), 'ssh cwd');
    expect(r.h.approvals[0].reason === 'see kernel', 'ssh reason');
    expect(calls.length === 0 && r.obs.includes('DENIED') && r.obs.includes('not now'), 'denied ssh did not run');

    r = await runAgent(root, [tool('ssh_exec', { host: 'pi', command: 'uname -a' }), 'FINAL: done'], {
      ssh,
      decide: () => ({ action: 'run_once' }),
    });
    expect(calls.length === 1 && r.obs.includes('ssh-ran uname -a'), 'approved ssh ran: ' + r.obs);

    r = await runAgent(root, [tool('ssh_exec', { host: 'pi', command: 'git status' }), 'FINAL: done'], { ssh });
    expect(r.h.approvals.length === 0 && calls.length === 2, 'allowlisted ssh ran without card');

    r = await runAgent(root, [tool('ssh_exec', { host: 'pi', command: 'ls; rm -rf /tmp/x' }), 'FINAL: done'], { ssh, destructiveOk: false });
    expect(r.h.destructive.length === 1 && calls.length === 2, 'ssh destructive gate kept');

    r = await runAgent(root, [tool('ssh_exec', { host: 'pi', command: 'uname -a' }), 'FINAL: done'], { ssh, desktop: false });
    expect(calls.length === 3, 'headless ssh unchanged');

    console.log('smoke-terminal-approval: PASS');
  } finally {
    globalThis.fetch = original;
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
