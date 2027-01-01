/**
 * Terminal command approval for agent-run commands (local run_terminal and SSH ssh_exec).
 *
 * When the desktop agent has an owner-approval callback and the workspace setting
 * is on (default), every agent command that is not on the workspace allowlist waits
 * for the owner: Run once, Always allow (exact or prefix), or Deny with a note.
 *
 * The allowlist lives in <project>/.jewbot/terminal-approval.json. It never bypasses
 * the destructive-command gate: callers run that gate first, and a destructive
 * command is never reported as allowlisted here.
 *
 * Allowlist matching is deliberately strict:
 * - command substitution ($(...), backticks, <(...), >(...)) never matches;
 * - chained commands (; && || | & newlines, subshells, groups) match only when
 *   every part matches an allowlist entry;
 * - redirects, background jobs, env assignments, and wrappers (sudo, env, xargs,
 *   sh -c, eval, ...) never match;
 * - read-only commands with write-capable flags (git --output, --ext-diff,
 *   -c/--config-env, sort -o, date -s, ...) never match.
 */

import * as fs from 'fs';
import * as path from 'path';
import { checkShellCommand } from '../safety';

export type AllowMatch = 'exact' | 'prefix';

export interface AllowEntry {
  match: AllowMatch;
  value: string;
}

export interface TerminalApprovalSettings {
  /** Default true. False restores the old destructive-only behavior. */
  enabled: boolean;
  allowlist: AllowEntry[];
}

export const DEFAULT_ALLOWLIST: AllowEntry[] = [
  { match: 'prefix', value: 'ls' },
  { match: 'prefix', value: 'pwd' },
  { match: 'prefix', value: 'cat' },
  { match: 'prefix', value: 'git status' },
  { match: 'prefix', value: 'git diff' },
  { match: 'prefix', value: 'git log' },
];

export function terminalApprovalPath(projectRoot: string): string {
  return path.join(projectRoot, '.jewbot', 'terminal-approval.json');
}

function cleanEntry(raw: unknown): AllowEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const match = (raw as { match?: unknown }).match;
  const value = (raw as { value?: unknown }).value;
  if (match !== 'exact' && match !== 'prefix') return null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4000 || /[\0]/.test(trimmed)) return null;
  return { match, value: trimmed };
}

export function loadTerminalApproval(projectRoot: string): TerminalApprovalSettings {
  const file = terminalApprovalPath(projectRoot);
  try {
    if (!fs.existsSync(file)) return { enabled: true, allowlist: DEFAULT_ALLOWLIST.map((e) => ({ ...e })) };
    if (fs.lstatSync(file).isSymbolicLink()) return { enabled: true, allowlist: [] };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { enabled: true, allowlist: [] };
    const obj = parsed as { enabled?: unknown; allowlist?: unknown };
    const enabled = obj.enabled !== false;
    const allowlist = Array.isArray(obj.allowlist)
      ? obj.allowlist.map(cleanEntry).filter((e): e is AllowEntry => e !== null)
      : DEFAULT_ALLOWLIST.map((e) => ({ ...e }));
    return { enabled, allowlist };
  } catch {
    // Unreadable file: approval stays on, and nothing is allowlisted.
    return { enabled: true, allowlist: [] };
  }
}

export function saveTerminalApproval(projectRoot: string, settings: TerminalApprovalSettings): TerminalApprovalSettings {
  const dir = path.join(projectRoot, '.jewbot');
  fs.mkdirSync(dir, { recursive: true });
  const clean: TerminalApprovalSettings = {
    enabled: settings.enabled !== false,
    allowlist: settings.allowlist.map(cleanEntry).filter((e): e is AllowEntry => e !== null),
  };
  const file = terminalApprovalPath(projectRoot);
  const tmp = path.join(dir, `.terminal-approval.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
  return clean;
}

export function addAllowEntry(projectRoot: string, entry: AllowEntry): TerminalApprovalSettings {
  const current = loadTerminalApproval(projectRoot);
  const next = cleanEntry(entry);
  if (!next) throw new Error('Invalid allowlist entry');
  if (!current.allowlist.some((e) => e.match === next.match && e.value === next.value)) current.allowlist.push(next);
  return saveTerminalApproval(projectRoot, current);
}

export interface AllowlistVerdict {
  allowed: boolean;
  reason: string;
}

interface Split {
  segments: string[];
  substitution: boolean;
  redirect: boolean;
  background: boolean;
  grouping: boolean;
  unbalanced: boolean;
}

/** Quote-aware split on shell control operators. */
export function splitShell(command: string): Split {
  const out: Split = { segments: [], substitution: false, redirect: false, background: false, grouping: false, unbalanced: false };
  let cur = '';
  let quote: '"' | "'" | null = null;
  const push = () => {
    if (cur.trim()) out.segments.push(cur.trim());
    cur = '';
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (quote === "'") {
      if (ch === "'") quote = null;
      cur += ch;
      continue;
    }
    if (ch === '\\') {
      cur += ch;
      if (i + 1 < command.length) cur += command[++i];
      continue;
    }
    if (ch === '`' || (ch === '$' && next === '(') || ((ch === '<' || ch === '>') && next === '(')) {
      out.substitution = true;
      cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '>' || ch === '<') {
      out.redirect = true;
      cur += ch;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      out.grouping = true;
      push();
      continue;
    }
    if (ch === '&' && next === '&') {
      push();
      i++;
      continue;
    }
    if (ch === '|') {
      push();
      if (next === '|') i++;
      continue;
    }
    if (ch === '&') {
      if (next === '>') {
        out.redirect = true;
        cur += ch;
        continue;
      }
      out.background = true;
      push();
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      push();
      continue;
    }
    cur += ch;
  }
  if (quote) out.unbalanced = true;
  push();
  return out;
}

function tokenize(segment: string): string[] | null {
  const tokens: string[] = [];
  let cur = '';
  let has = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < segment.length) {
      cur += segment[++i];
      has = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has) tokens.push(cur);
      cur = '';
      has = false;
      continue;
    }
    cur += ch;
    has = true;
  }
  if (quote) return null;
  if (has) tokens.push(cur);
  return tokens;
}

const READ_ONLY_GIT = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'describe', 'blame', 'shortlog']);

function segmentAllowed(segment: string, allowlist: AllowEntry[]): boolean {
  const tokens = tokenize(segment);
  if (!tokens || !tokens.length) return false;
  // env assignment prefix, wrappers, and leading paths are never auto-allowed
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) return false;
  if (tokens[0].includes('/')) return false;
  const bin = tokens[0];
  if (['sudo', 'env', 'command', 'xargs', 'sh', 'bash', 'zsh', 'eval', 'exec', 'nohup', 'time', 'nice', 'watch', 'timeout', 'find', 'tee', 'doas'].includes(bin)) {
    // find/tee can write; the others can run anything. Only an exact entry may allow them.
    if (!allowlist.some((e) => e.match === 'exact' && sameTokens(e.value, tokens))) return false;
    return true;
  }
  if (bin === 'git') {
    const sub = tokens[1];
    if (tokens.some((t) => t === '-c' || t.startsWith('-c') || t === '-C' || t.startsWith('--config-env') || t.startsWith('--git-dir') || t.startsWith('--work-tree') || t.startsWith('--exec-path'))) return false;
    const rest = tokens.slice(2);
    if (rest.some((t) => t.startsWith('--output') || t.startsWith('--ext-diff') || t.startsWith('--textconv') || t === '-O' || t.startsWith('--open-files-in-pager'))) return false;
    if (sub && !READ_ONLY_GIT.has(sub) && !allowlist.some((e) => e.match === 'exact' && sameTokens(e.value, tokens))) {
      // Non read-only git subcommands are only auto-allowed by an exact entry the owner saved.
      return false;
    }
  }
  if (bin === 'sort' && tokens.some((t) => t === '-o' || t.startsWith('--output') || (t.startsWith('-') && !t.startsWith('--') && t.includes('o')))) return false;
  if (bin === 'date' && tokens.some((t) => t === '-s' || t.startsWith('--set'))) return false;
  if ((bin === 'cat' || bin === 'ls') && tokens.some((t) => t.startsWith('--compress-prog'))) return false;

  for (const entry of allowlist) {
    const want = tokenize(entry.value);
    if (!want || !want.length) continue;
    if (entry.match === 'exact') {
      if (want.length === tokens.length && want.every((t, i) => t === tokens[i])) return true;
    } else if (want.length <= tokens.length && want.every((t, i) => t === tokens[i])) {
      return true;
    }
  }
  return false;
}

function sameTokens(value: string, tokens: string[]): boolean {
  const want = tokenize(value);
  return !!want && want.length === tokens.length && want.every((t, i) => t === tokens[i]);
}

/** True only when the command is safe to run without a card. Destructive commands are never allowlisted. */
export function checkAllowlist(command: string, allowlist: AllowEntry[]): AllowlistVerdict {
  const trimmed = command.trim();
  if (!trimmed) return { allowed: false, reason: 'Empty command' };
  const decision = checkShellCommand(trimmed);
  if (!decision.ok) return { allowed: false, reason: 'Destructive commands always need the owner gate' };
  if (mutationLike(trimmed)) return { allowed: false, reason: 'File-changing commands always need the owner gate' };
  const split = splitShell(trimmed);
  if (split.substitution) return { allowed: false, reason: 'Command substitution never matches the allowlist' };
  if (split.unbalanced) return { allowed: false, reason: 'Unbalanced quotes' };
  if (split.redirect) return { allowed: false, reason: 'Redirects never match the allowlist' };
  if (split.background) return { allowed: false, reason: 'Background jobs never match the allowlist' };
  if (split.grouping) return { allowed: false, reason: 'Subshells and groups never match the allowlist' };
  if (!split.segments.length) return { allowed: false, reason: 'Empty command' };
  // An exact entry for the whole chained command is an explicit owner choice.
  if (split.segments.length > 1 && allowlist.some((e) => e.match === 'exact' && e.value.replace(/\s+/g, ' ') === trimmed.replace(/\s+/g, ' '))) {
    return { allowed: true, reason: 'Exact allowlist entry' };
  }
  for (const segment of split.segments) {
    if (!segmentAllowed(segment, allowlist)) return { allowed: false, reason: `Not on the allowlist: ${segment}` };
  }
  return { allowed: true, reason: split.segments.length > 1 ? 'Every part is on the allowlist' : 'On the allowlist' };
}

function mutationLike(command: string): boolean {
  const split = splitShell(command);
  return split.segments.some((s) => {
    const t = tokenize(s) ?? [];
    return /^(rm|unlink|mv|rename)$/.test(t[0] ?? '');
  });
}

/** Suggested prefix for "Always allow this command prefix": the binary, plus the subcommand for git. */
export function suggestPrefix(command: string): string {
  const split = splitShell(command);
  const tokens = tokenize(split.segments[0] ?? command.trim()) ?? [];
  if (!tokens.length) return command.trim();
  if (tokens[0] === 'git' && tokens[1]) return `git ${tokens[1]}`;
  return tokens[0];
}
