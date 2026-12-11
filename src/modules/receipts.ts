/**
 * Run receipts for local modules.
 *
 * Each file is `<store>/.jewbot/receipts/<id>.md`. Spend is always $0.
 * A symlinked store root or a symlinked `.jewbot` directory is refused.
 * Nothing here calls a model or spends.
 */

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { assertInsideProject, redactSecrets } from './safety';

export interface ModuleReceiptInput {
  module: string;
  status: string;
  /** Receipt id. A safe token is used as the file name. Anything else is replaced. */
  id?: string;
  /** Extra one-line fields. Newlines are flattened. */
  fields?: Record<string, string>;
  /** Optional markdown body after the field list. */
  body?: string;
}

export interface ModuleReceipt {
  id: string;
  /** Project-relative posix path. */
  path: string;
  absolute: string;
}

export function resolveModuleStore(explicit?: string): string {
  const raw = (explicit !== undefined ? explicit : process.env.JEWBOT_PROJECT_ROOT || process.cwd()).trim();
  if (!raw) throw new Error('Module store root is empty.');
  const abs = path.resolve(raw);
  if (!fs.existsSync(abs)) throw new Error(`Module store root is not a directory: ${abs}`);
  const stat = fs.lstatSync(abs);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Module store root is not a real directory: ${abs}`);
  }
  return fs.realpathSync(abs);
}

export function writeModuleReceipt(storeRoot: string, input: ModuleReceiptInput): ModuleReceipt {
  const root = resolveModuleStore(storeRoot);
  const id = safeReceiptId(input.module, input.id);
  refuseJewbotSymlink(root);
  const dir = path.join(root, '.jewbot', 'receipts');
  const abs = path.join(dir, `${id}.md`);
  const decision = assertInsideProject(root, abs);
  if (!decision.ok) throw new Error(decision.reason);
  fs.mkdirSync(path.join(root, '.jewbot'), { recursive: true, mode: 0o700 });
  refuseJewbotSymlink(root);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) {
    throw new Error('Refusing to follow a symlinked receipts directory.');
  }
  if (fs.existsSync(abs) && fs.lstatSync(abs).isSymbolicLink()) {
    throw new Error('Refusing to follow a symlinked receipt.');
  }
  const lines = [
    `# ${input.module} receipt`,
    '',
    `- timestamp: ${new Date().toISOString()}`,
    `- module: ${input.module}`,
    `- id: ${id}`,
    `- status: ${input.status}`,
    `- spend: $0`,
  ];
  const fields = input.fields || {};
  for (const key of Object.keys(fields)) {
    const label = key.replace(/[^a-z0-9 _-]/gi, '').trim() || 'field';
    const value = fields[key].replace(/\s+/g, ' ').trim();
    lines.push(`- ${label}: ${value}`);
  }
  if (input.body && input.body.trim()) {
    lines.push('', input.body.trim(), '');
  } else {
    lines.push('');
  }
  const text = redactSecrets(lines.join('\n'));
  const tmp = path.join(dir, `.${id}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, text.endsWith('\n') ? text : `${text}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, abs);
  fs.chmodSync(abs, 0o600);
  return { id, path: `.jewbot/receipts/${id}.md`, absolute: abs };
}

function refuseJewbotSymlink(root: string): void {
  const jewbot = path.join(root, '.jewbot');
  if (fs.existsSync(jewbot) && fs.lstatSync(jewbot).isSymbolicLink()) {
    throw new Error('Refusing to follow a symlinked .jewbot directory.');
  }
}

function safeReceiptId(moduleName: string, explicit?: string): string {
  if (explicit && /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(explicit)) return explicit;
  const prefix = moduleName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'run';
  return `${prefix}_${randomUUID().replace(/-/g, '')}`;
}
