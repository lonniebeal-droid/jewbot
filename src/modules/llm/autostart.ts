/**
 * Boot-time Ollama availability probe and optional local autostart.
 *
 * Probes `127.0.0.1:11434` and every routable host in the Ollama registry
 * (`~/.jewbot/ollama-hosts.json`, or `JEWBOT_OLLAMA_HOSTS`). Only the local
 * serve is started, and only when `JEWBOT_OLLAMA_AUTOSTART` is not `"0"`.
 * A failed start marks the Ollama module down with `autostart_failed` and
 * does not throw, so boot continues. Restart stops only the pid this module
 * spawned. A serve it did not start is left running, and the caller gets a
 * message instead. When nothing is listening, Restart starts a local serve.
 */

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadOllamaHosts } from './hosts';
import { isLocalOllamaHost, isPaidProviderHost, isRoutableFreeHost, normalizeOllamaHost, probeOllama } from './ollama';

export const LOCAL_OLLAMA_HOST = 'http://127.0.0.1:11434';
const POLL_INTERVAL_MS = 2_000;
const POLL_BUDGET_MS = 30_000;

/** Restart was asked to stop a serve this process did not launch. */
export const OLLAMA_NOT_STARTED_BY_JEWBOT = 'Ollama was not started by Jewbot. It was left running.';

/** Our pid was signaled, and something else is still listening. It is not killed. */
export const OLLAMA_FOREIGN_LISTENER =
  'Port 11434 is still in use by a process Jewbot did not start. It was left running.';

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
 * Stop the serve process this module started, then launch it again.
 * A process Jewbot did not start is not signaled. If that process is still
 * listening, the result reason says so. If nothing is listening, this starts
 * a local serve. An explicit restart ignores `JEWBOT_OLLAMA_AUTOSTART=0`.
 */
export async function restartOllamaServe(options: OllamaAutostartOptions = {}): Promise<OllamaAutostartResult> {
  const hooks = resolveHooks(options);
  const owned = serveHandle;
  if (!owned?.pid) return restartUnowned(hooks);
  try {
    hooks.stopServe(owned);
    serveHandle = null;
    const down = await waitUntilDown(hooks);
    if (!down) {
      return {
        attempted: true,
        ok: false,
        disabled: false,
        host: LOCAL_OLLAMA_HOST,
        models: [],
        probed: [LOCAL_OLLAMA_HOST],
        reason: OLLAMA_FOREIGN_LISTENER,
      };
    }
    return await startAndPoll(hooks, [LOCAL_OLLAMA_HOST]);
  } catch (err) {
    return failedRestart(err);
  }
}

/** No tracked pid. Leave a live server alone. Start one when the port is down. */
async function restartUnowned(hooks: ResolvedHooks): Promise<OllamaAutostartResult> {
  try {
    if (await localhostUp(hooks)) {
      return {
        attempted: false,
        ok: false,
        disabled: false,
        host: LOCAL_OLLAMA_HOST,
        models: [],
        probed: [LOCAL_OLLAMA_HOST],
        reason: OLLAMA_NOT_STARTED_BY_JEWBOT,
      };
    }
    return await startAndPoll(hooks, [LOCAL_OLLAMA_HOST]);
  } catch (err) {
    return failedRestart(err);
  }
}

async function localhostUp(hooks: ResolvedHooks): Promise<boolean> {
  try {
    const timeout = Math.min(REGISTRY_PROBE_MS, hooks.pollBudgetMs);
    const probe = await hooks.probe(LOCAL_OLLAMA_HOST, timeout);
    return probe.ok;
  } catch {
    return false;
  }
}

function failedRestart(err: unknown): OllamaAutostartResult {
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
}

/** Signal one tracked pid. On Unix this is that spawn's process group, not other listeners. */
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

