/**
 * Boot-time Ollama availability probe and optional local autostart.
 *
 * Probes `127.0.0.1:11434` and every routable host in the Ollama registry
 * (`~/.jewbot/ollama-hosts.json`, or `JEWBOT_OLLAMA_HOSTS`). Only the local
 * serve is started, and only when `JEWBOT_OLLAMA_AUTOSTART` is not `"0"`.
 * A failed start marks the Ollama module down with `autostart_failed` and
 * does not throw, so boot continues.
 */

import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadOllamaHosts } from './hosts';
import { isLocalOllamaHost, isPaidProviderHost, isRoutableFreeHost, normalizeOllamaHost, probeOllama } from './ollama';

export const LOCAL_OLLAMA_HOST = 'http://127.0.0.1:11434';
const POLL_INTERVAL_MS = 2_000;
const POLL_BUDGET_MS = 30_000;

export interface OllamaProbeResult {
  ok: boolean;
  models: string[];
  error?: string;
}

export interface ServeHandle {
  pid?: number;
  unref?: () => void;
  kill?: (signal?: NodeJS.Signals | number) => boolean;
  on?: (event: 'error', listener: (err: Error) => void) => void;
}

export interface OllamaAutostartOptions {
  env?: NodeJS.ProcessEnv;
  /** `timeoutMs` is the remaining poll budget. Probes must not outlive it. */
  probe?: (host: string, timeoutMs?: number) => Promise<OllamaProbeResult>;
  spawnServe?: () => ServeHandle;
  stopServe?: (proc: ServeHandle | null) => void;
  sleep?: (ms: number) => Promise<void>;
  /** Clock for the poll deadline. Defaults to `Date.now`. */
  now?: () => number;
  log?: (line: string) => void;
  /** Registry URLs. Default reads the Ollama host file and env list. */
  hosts?: () => string[];
  pollIntervalMs?: number;
  pollBudgetMs?: number;
}

export interface OllamaAutostartResult {
  attempted: boolean;
  ok: boolean;
  disabled: boolean;
  host: string;
  models: string[];
  probed: string[];
  reason?: string;
}

interface ResolvedHooks {
  env: NodeJS.ProcessEnv;
  probe: (host: string, timeoutMs?: number) => Promise<OllamaProbeResult>;
  spawnServe: () => ServeHandle;
  stopServe: (proc: ServeHandle | null) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (line: string) => void;
  hosts: () => string[];
  pollIntervalMs: number;
  pollBudgetMs: number;
}

const REGISTRY_PROBE_MS = 8_000;

let autostartFailure: string | null = null;
let serveHandle: ServeHandle | null = null;

export function ollamaAutostartFailure(): string | null {
  return autostartFailure;
}

export function clearOllamaAutostartFailure(): void {
  autostartFailure = null;
}

/** Test isolation. Does not stop a real process. */
export function resetOllamaAutostartForTests(): void {
  autostartFailure = null;
  serveHandle = null;
}

export function autostartDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.JEWBOT_OLLAMA_AUTOSTART === '0';
}

/**
 * Probe configured hosts. When local Ollama is down and autostart is enabled,
 * start `ollama serve` and poll `/api/tags`. Never throws.
 */
export async function autostartOllamaOnBoot(options: OllamaAutostartOptions = {}): Promise<OllamaAutostartResult> {
  const hooks = resolveHooks(options);
  try {
    const probed = await probeRegistry(hooks);
    const local = probed.find((row) => row.host === LOCAL_OLLAMA_HOST);
    if (autostartDisabled(hooks.env)) {
      return {
        attempted: false,
        ok: !!local?.ok,
        disabled: true,
        host: LOCAL_OLLAMA_HOST,
        models: local?.models ?? [],
        probed: probed.map((row) => row.host),
      };
    }
    if (local?.ok) {
      autostartFailure = null;
      return {
        attempted: false,
        ok: true,
        disabled: false,
        host: LOCAL_OLLAMA_HOST,
        models: local.models,
        probed: probed.map((row) => row.host),
      };
    }
    return await startAndPoll(hooks, probed.map((row) => row.host));
  } catch (err) {
    autostartFailure = 'autostart_failed';
    const message = err instanceof Error ? err.message : String(err);
    return {
      attempted: true,
      ok: false,
      disabled: false,
      host: LOCAL_OLLAMA_HOST,
      models: [],
      probed: [],
      reason: `autostart_failed ${message}`,
    };
  }
}

/**
 * Stop the serve process this module started (and any listener on port 11434
 * when using the default stop hook), then launch it again and refresh the
 * autostart flag. An explicit restart ignores `JEWBOT_OLLAMA_AUTOSTART=0`.
 */
export async function restartOllamaServe(options: OllamaAutostartOptions = {}): Promise<OllamaAutostartResult> {
  const hooks = resolveHooks(options);
  try {
    hooks.stopServe(serveHandle);
    serveHandle = null;
    const down = await waitUntilDown(hooks);
    if (!down) {
      autostartFailure = 'autostart_failed';
      return {
        attempted: true,
        ok: false,
        disabled: false,
        host: LOCAL_OLLAMA_HOST,
        models: [],
        probed: [LOCAL_OLLAMA_HOST],
        reason: 'autostart_failed port still in use',
      };
    }
    return await startAndPoll(hooks, [LOCAL_OLLAMA_HOST]);
  } catch (err) {
    autostartFailure = 'autostart_failed';
    const message = err instanceof Error ? err.message : String(err);
    return {
      attempted: true,
      ok: false,
      disabled: false,
      host: LOCAL_OLLAMA_HOST,
      models: [],
      probed: [LOCAL_OLLAMA_HOST],
      reason: `autostart_failed ${message}`,
    };
  }
}

async function startAndPoll(hooks: ResolvedHooks, alreadyProbed: string[]): Promise<OllamaAutostartResult> {
  let spawnError: string | null = null;
  try {
    const proc = hooks.spawnServe();
    serveHandle = proc;
    proc.on?.('error', (err) => {
      spawnError = err.message;
    });
  } catch (err) {
    autostartFailure = 'autostart_failed';
    const message = err instanceof Error ? err.message : String(err);
    return {
      attempted: true,
      ok: false,
      disabled: false,
      host: LOCAL_OLLAMA_HOST,
      models: [],
      probed: alreadyProbed,
      reason: `autostart_failed ${message}`,
    };
  }

  const deadline = hooks.now() + hooks.pollBudgetMs;
  while (hooks.now() < deadline) {
    if (spawnError) break;
    const remaining = deadline - hooks.now();
    if (remaining <= 0) break;
    let probe: OllamaProbeResult;
    try {
      probe = await hooks.probe(LOCAL_OLLAMA_HOST, remaining);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      probe = { ok: false, models: [], error: message };
    }
    if (probe.ok) {
      autostartFailure = null;
      const models = probe.models.join(',');
      hooks.log(`OLLAMA_AUTOSTART_OK host=${LOCAL_OLLAMA_HOST} models=${models}`);
      return {
        attempted: true,
        ok: true,
        disabled: false,
        host: LOCAL_OLLAMA_HOST,
        models: probe.models,
        probed: alreadyProbed,
      };
    }
    const after = deadline - hooks.now();
    if (after <= 0 || spawnError) break;
    await hooks.sleep(Math.min(hooks.pollIntervalMs, after));
  }

  autostartFailure = 'autostart_failed';
  const detail = spawnError ? ` ${spawnError}` : '';
  return {
    attempted: true,
    ok: false,
    disabled: false,
    host: LOCAL_OLLAMA_HOST,
    models: [],
    probed: alreadyProbed,
    reason: `autostart_failed${detail}`,
  };
}

async function waitUntilDown(hooks: ResolvedHooks): Promise<boolean> {
  const deadline = hooks.now() + hooks.pollBudgetMs;
  while (hooks.now() < deadline) {
    const remaining = deadline - hooks.now();
    if (remaining <= 0) break;
    try {
      const probe = await hooks.probe(LOCAL_OLLAMA_HOST, remaining);
      if (!probe.ok) return true;
    } catch {
      return true;
    }
    const after = deadline - hooks.now();
    if (after <= 0) break;
    await hooks.sleep(Math.min(hooks.pollIntervalMs, after));
  }
  return false;
}

async function probeRegistry(hooks: ResolvedHooks): Promise<Array<{ host: string; ok: boolean; models: string[] }>> {
  const targets = probeTargets(readHostList(hooks));
  const timeout = Math.min(REGISTRY_PROBE_MS, hooks.pollBudgetMs);
  const rows: Array<{ host: string; ok: boolean; models: string[] }> = [];
  for (const host of targets) {
    try {
      const probe = await hooks.probe(host, timeout);
      rows.push({ host, ok: probe.ok, models: probe.models });
    } catch {
      rows.push({ host, ok: false, models: [] });
    }
  }
  return rows;
}

function readHostList(hooks: ResolvedHooks): string[] {
  try {
    const listed = hooks.hosts();
    if (!Array.isArray(listed) || !listed.length) return [LOCAL_OLLAMA_HOST];
    return listed;
  } catch {
    return [LOCAL_OLLAMA_HOST];
  }
}

/** Local serve plus every routable registry host. Paid and public hosts are skipped. */
export function probeTargets(hosts: string[]): string[] {
  const out: string[] = [LOCAL_OLLAMA_HOST];
  for (const raw of hosts) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let normalized: string;
    try {
      normalized = normalizeOllamaHost(raw);
    } catch {
      continue;
    }
    if (isPaidProviderHost(normalized) || !isRoutableFreeHost(normalized)) continue;
    if (!out.includes(normalized)) out.push(normalized);
  }
  return out;
}

function resolveHooks(options: OllamaAutostartOptions): ResolvedHooks {
  const interval = positive(options.pollIntervalMs, POLL_INTERVAL_MS);
  return {
    env: options.env ?? process.env,
    probe: options.probe ?? defaultProbe,
    spawnServe: options.spawnServe ?? defaultSpawn,
    stopServe: options.stopServe ?? defaultStop,
    sleep: options.sleep ?? defaultSleep,
    now: options.now ?? (() => Date.now()),
    log: options.log ?? defaultLog,
    hosts: options.hosts ?? defaultHostList,
    pollIntervalMs: interval,
    pollBudgetMs: positive(options.pollBudgetMs, POLL_BUDGET_MS),
  };
}

function positive(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

function defaultHostList(): string[] {
  try {
    return loadOllamaHosts()
      .map((entry) => entry.host)
      .filter((host) => !!host);
  } catch {
    return [LOCAL_OLLAMA_HOST];
  }
}

async function defaultProbe(host: string, timeoutMs?: number): Promise<OllamaProbeResult> {
  let normalized: string;
  try {
    normalized = normalizeOllamaHost(host);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, models: [], error: message };
  }
  if (isPaidProviderHost(normalized) || !isRoutableFreeHost(normalized)) {
    return { ok: false, models: [], error: `refused ${normalized}` };
  }
  const timeout = timeoutMs && timeoutMs > 0 ? timeoutMs : REGISTRY_PROBE_MS;
  return probeOllama(
    {
      host: normalized,
      model: 'unused',
      allowPaidApis: false,
      allowPrivateLan: !isLocalOllamaHost(normalized),
    },
    timeout,
  );
}

function defaultSpawn(): ServeHandle {
  const dir = path.join(os.homedir(), '.jewbot');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const logFile = path.join(dir, 'ollama.log');
  const logFd = fs.openSync(logFile, 'a', 0o600);
  const proc = spawn('ollama', ['serve'], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: process.env,
  });
  proc.unref();
  fs.closeSync(logFd);
  return {
    pid: proc.pid,
    unref: () => proc.unref(),
    kill: (signal) => proc.kill(signal),
    on: (event, listener) => {
      proc.on(event, listener);
    },
  };
}

function defaultStop(proc: ServeHandle | null): void {
  const pid = proc?.pid;
  if (pid && pid > 0) signalPid(pid);
  for (const listener of pidsListeningOn(11434)) {
    if (listener === pid) continue;
    signalPid(listener);
  }
}

function signalPid(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGTERM');
      return;
    } catch {
      // Not a process group. Fall through to the pid itself.
    }
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // The process is already gone.
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function defaultLog(line: string): void {
  console.log(line);
  try {
    const dir = path.join(os.homedir(), '.jewbot');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(dir, 'ollama.log'), `${line}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // A log-file failure must not block boot.
  }
}

/** Listeners on `port`: `/proc` on Linux, `lsof` on macOS, `netstat` on Windows. */
function pidsListeningOn(port: number): number[] {
  if (process.platform === 'darwin') return commandPids('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], pidsFromLsof);
  if (process.platform === 'win32') return commandPids('netstat', ['-ano'], (text) => pidsFromNetstat(text, port));
  if (process.platform !== 'linux') return [];
  const hexPort = port.toString(16).toUpperCase().padStart(4, '0');
  const inodes = new Set<string>();
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 10) continue;
      const local = parts[1] || '';
      if (!local.endsWith(`:${hexPort}`)) continue;
      if (parts[3] !== '0A') continue;
      const inode = parts[9];
      if (inode && inode !== '0') inodes.add(inode);
    }
  }
  if (!inodes.size) return [];
  const pids: number[] = [];
  let entries: string[] = [];
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const fdDir = `/proc/${entry}/fd`;
    let fds: string[] = [];
    try {
      fds = fs.readdirSync(fdDir);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const target = fs.readlinkSync(path.join(fdDir, fd));
        const match = /^socket:\[(\d+)\]$/.exec(target);
        if (match && inodes.has(match[1])) {
          pids.push(Number(entry));
          break;
        }
      } catch {
        // The fd disappeared while we were reading it.
      }
    }
  }
  return pids;
}

/** PIDs from `lsof -t` (one pid per line). */
export function pidsFromLsof(stdout: string): number[] {
  const pids = new Set<number>();
  for (const line of stdout.split('\n')) {
    const pid = Number(line.trim());
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

/** LISTENING rows from `netstat -ano` whose local address ends at `port`. */
export function pidsFromNetstat(stdout: string, port: number): number[] {
  const pids = new Set<number>();
  const suffix = `:${port}`;
  for (const line of stdout.split('\n')) {
    if (!/LISTENING/i.test(line)) continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    const local = parts[1] || '';
    if (!local.endsWith(suffix)) continue;
    const pid = Number(parts[parts.length - 1]);
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

function commandPids(command: string, args: string[], parse: (text: string) => number[]): number[] {
  try {
    const out = execFileSync(command, args, { encoding: 'utf8', timeout: 2_000, windowsHide: true });
    return parse(out);
  } catch {
    return [];
  }
}
