/**
 * Local Ollama binding for Echo.
 * Health is GET /api/tags. A task is POST /api/chat.
 * Both call assertLocalSpendOnly before any helper in src/modules/llm/ollama.ts.
 * Default runtime is http://127.0.0.1:11434 and model tinyllama.
 * A non-local host is refused even when JEWBOT_ALLOW_PAID=1.
 */

import { enqueueCascadeTask } from '../cascade';
import {
  assertOllamaAllowed,
  chatOnce,
  type ChatMessage,
  type ChatStreamOptions,
  defaultOllamaConfig,
  isLocalOllamaHost,
  isPaidProviderHost,
  normalizeOllamaHost,
  type OllamaConfig,
  probeOllama,
} from '../llm/ollama';
import type { ModuleHealth } from '../plugin/types';
import { resolveModuleStore, writeModuleReceipt } from '../receipts';
import { assertLocalSpendOnly } from '../safety';

export const ECHO_HOST = 'http://127.0.0.1:11434';
export const ECHO_MODEL = 'tinyllama';

const ECHO_SYSTEM = [
  'You are Echo, a local worker.',
  'You run on Ollama at 127.0.0.1:11434 with model tinyllama.',
  'Answer the task in plain text.',
  'Do not ask for passwords, API keys, tokens, or keystrokes.',
  'Do not call a paid API and do not claim a cloud agent ran.',
].join(' ');

export interface EchoRunOptions extends ChatStreamOptions {
  /** Directory that contains `.jewbot/`. Defaults to JEWBOT_PROJECT_ROOT or the process cwd. */
  storeRoot?: string;
}

export interface EchoFollowUp {
  id: string;
  title: string;
  prompt: string;
  status: 'pending';
}

export interface EchoTaskResult {
  module: 'echo';
  spend: 'local-only';
  /** Always $0. Echo never calls a paid host. */
  spendAmount: '$0';
  tool: 'echo_task';
  host: string;
  model: string;
  /** True when the task asked for credentials or keystrokes. No model hop and no follow-up. */
  refused: boolean;
  status: 'dispatched' | 'refused';
  answer: string;
  receipt: string;
  receiptId: string;
  /** Cascade task id when a follow-up was queued. Null when the task was refused. */
  followUpId: string | null;
  followUp: EchoFollowUp | null;
}

/**
 * Echo's own defaults. An explicit host or model wins.
 * OLLAMA_HOST is used only when the caller did not pass a host.
 * The model stays tinyllama unless the caller passes one. JEWBOT_MODEL is not Echo's model.
 */
export function resolveEchoConfig(partial?: Partial<OllamaConfig>): OllamaConfig {
  const explicitHost = partial?.host?.trim();
  const explicitModel = partial?.model?.trim();
  let host = ECHO_HOST;
  if (explicitHost) {
    host = normalizeOllamaHost(explicitHost);
  } else if ((process.env.OLLAMA_HOST || '').trim()) {
    host = defaultOllamaConfig().host;
  }
  return {
    host,
    model: explicitModel || ECHO_MODEL,
    allowPaidApis: false,
  };
}

/**
 * Spend gate. assertLocalSpendOnly runs before any Ollama helper.
 * Localhost passes. Every other host throws and does not open a socket.
 */
export function assertEchoLocal(partial?: Partial<OllamaConfig>): OllamaConfig {
  const cfg = resolveEchoConfig(partial);
  const decision = assertLocalSpendOnly(false);
  const local = isLocalOllamaHost(cfg.host) && !isPaidProviderHost(cfg.host);
  if (!local) {
    const reason = decision.ok ? 'Echo runs on local Ollama only.' : decision.reason;
    throw new Error(`${reason} Refusing ${cfg.host}.`);
  }
  if (!cfg.model) throw new Error('Echo model is empty.');
  assertOllamaAllowed(cfg);
  return cfg;
}

/** A task that wants a secret or a keystroke log. Echo does not collect those. */
export function isSensitiveEchoTask(task: string): boolean {
  const q = task.toLowerCase();
  if (/\b(password|passphrase|api[-_ ]?key|secret key|private key|credential)s?\b/.test(q)) return true;
  if (/\b(oauth|bearer|access)\s+token\b/.test(q)) return true;
  if (/\b(keystroke|keystrokes|keylog|key logger|keylogger)\b/.test(q)) return true;
  return false;
}

/** Tags ping. A refused host returns ok:false and does not fetch. */
export async function echoHealth(partial?: Partial<OllamaConfig>): Promise<ModuleHealth> {
  try {
    const cfg = assertEchoLocal(partial);
    const probe = await probeOllama(cfg);
    if (!probe.ok) return { ok: false, detail: probe.error || 'ollama down' };
    const names = probe.models.slice(0, 3).join(', ');
    return { ok: true, detail: names ? `ollama tags: ${names}` : 'ollama tags: (no models)' };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * echo_task. Asserts local spend, then chats on Ollama.
 * A normal task enqueues one follow-up on `.jewbot/cascade.json`.
 * Credential and keystroke requests return without a fetch and without a follow-up.
 * Every run writes `.jewbot/receipts/<id>.md` with spend $0.
 */
export async function echoTask(
  task: string,
  partial?: Partial<OllamaConfig>,
  options?: EchoRunOptions,
): Promise<EchoTaskResult> {
  const text = task.trim();
  if (!text) throw new Error('echo_task needs a task.');
  if (text.length > 8_000) throw new Error('echo_task is too long.');
  const cfg = assertEchoLocal(partial);
  const store = resolveModuleStore(options?.storeRoot);
  if (isSensitiveEchoTask(text)) {
    const receipt = writeModuleReceipt(store, {
      module: 'echo',
      status: 'refused',
      fields: {
        task: clipLine(text, 300),
        followUpId: 'none',
        detail: 'No follow-up was queued. Echo does not collect credentials or keystrokes.',
      },
    });
    return {
      module: 'echo',
      spend: 'local-only',
      spendAmount: '$0',
      tool: 'echo_task',
      host: cfg.host,
      model: cfg.model,
      refused: true,
      status: 'refused',
      answer: 'Echo does not collect credentials or keystrokes. Rephrase the task without secrets.',
      receipt: receipt.path,
      receiptId: receipt.id,
      followUpId: null,
      followUp: null,
    };
  }
  const messages: ChatMessage[] = [
    { role: 'system', content: ECHO_SYSTEM },
    { role: 'user', content: text },
  ];
  const answer = (await chatOnce(messages, cfg, options)).trim();
  const title = followUpTitle(text);
  const prompt = followUpPrompt(text, answer);
  let queued;
  try {
    queued = enqueueCascadeTask(store, { title, prompt });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    writeModuleReceipt(store, {
      module: 'echo',
      status: 'failed',
      fields: {
        task: clipLine(text, 300),
        followUpId: 'none',
        detail: clipLine(message, 300),
      },
    });
    throw err;
  }
  const followUp: EchoFollowUp = {
    id: queued.id,
    title: queued.title,
    prompt: queued.prompt,
    status: 'pending',
  };
  const receipt = writeModuleReceipt(store, {
    module: 'echo',
    status: 'dispatched',
    fields: {
      task: clipLine(text, 300),
      followUpId: followUp.id,
      followUpTitle: followUp.title,
      followUpStatus: followUp.status,
      detail: `Dispatched follow-up ${followUp.id} onto .jewbot/cascade.json`,
    },
    body: [
      '## Follow-up',
      '',
      `- id: ${followUp.id}`,
      `- title: ${followUp.title}`,
      `- status: ${followUp.status}`,
      '',
      followUp.prompt,
    ].join('\n'),
  });
  return {
    module: 'echo',
    spend: 'local-only',
    spendAmount: '$0',
    tool: 'echo_task',
    host: cfg.host,
    model: cfg.model,
    refused: false,
    status: 'dispatched',
    answer,
    receipt: receipt.path,
    receiptId: receipt.id,
    followUpId: followUp.id,
    followUp,
  };
}

function followUpTitle(task: string): string {
  const line = clipLine(task, 140);
  return clipLine(`Echo: ${line}`, 160);
}

function followUpPrompt(task: string, answer: string): string {
  const body = [
    'Echo follow-up. Continue this local task on the cascade queue.',
    'Stay on local Ollama. Spend is $0.',
    'Do not call a paid API, do not collect credentials or keystrokes, and do not approve a human gate.',
    '',
    `Original task: ${clipLine(task, 2000)}`,
    '',
    `Local reply: ${clipLine(answer || '(empty)', 4000)}`,
  ].join('\n');
  return body.length > 8_000 ? body.slice(0, 8_000) : body;
}

function clipLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return flat.slice(0, max);
}
