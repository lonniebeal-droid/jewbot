/**
 * Local session file. Chat lines, a pending approval, and the last agent
 * status survive a process restart. The file stays under the project .jewbot
 * directory. It is not sent to a model host.
 */

import * as fs from 'fs';
import * as path from 'path';

export interface SessionMessage {
  role: 'user' | 'assistant';
  content: string;
  at: string;
}

export interface PendingApproval {
  kind: 'edit' | 'delete' | 'rename' | 'shell';
  id: string;
  path?: string;
  renameFrom?: string;
  original?: string;
  proposed?: string;
  unifiedDiff?: string;
  command?: string;
  createdAt: string;
}

export interface PersistedSession {
  version: 1;
  messages: SessionMessage[];
  pending: PendingApproval | null;
  agent: { status: string; goal?: string };
  updatedAt: string;
}

export function emptySession(): PersistedSession {
  return { version: 1, messages: [], pending: null, agent: { status: 'idle' }, updatedAt: new Date().toISOString() };
}

export function sessionPath(projectRoot: string): string {
  return path.join(projectRoot, '.jewbot', 'session.json');
}

export function loadSession(projectRoot: string): PersistedSession {
  const file = sessionPath(projectRoot);
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) return emptySession();
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as PersistedSession;
    if (parsed.version !== 1 || !Array.isArray(parsed.messages)) return emptySession();
    return parsed;
  } catch {
    return emptySession();
  }
}

export function saveSession(projectRoot: string, session: PersistedSession): void {
  const file = sessionPath(projectRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const next = { ...session, version: 1 as const, updatedAt: new Date().toISOString() };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}
