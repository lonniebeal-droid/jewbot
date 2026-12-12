/**
 * Local TwinRent plan file.
 *
 * Reads and writes `<root>/.jewbot/twinrent-plan.json`. Step rows store ids
 * and statuses only. A staged draft and the publish-prep checklist live
 * beside those rows. Publish cannot be marked done. Nothing here opens a socket.
 */

import * as fs from 'fs';
import * as path from 'path';
import { writeModuleReceipt } from '../receipts';
import { assertInsideProject } from '../safety';
import {
  bundledPlan,
  cloneStep,
  isPublishPrepId,
  isTwinrentStepId,
  PLAN_FILE_VERSION,
  PUBLISH_GATE,
  PUBLISH_PREP_IDS,
  STEP_STATUSES,
  type PublishPrepId,
  type StagedListing,
  type StepStatus,
  type TwinrentStep,
  type TwinrentStepId,
} from './checklist';

const FILE_NAME = 'twinrent-plan.json';
const MAX_BYTES = 64 * 1024;
const MAX_FACTS = 2_000;
const MAX_NOTE = 4_000;
const MAX_TITLE = 160;
const MAX_DESCRIPTION = 2_000;
const MAX_PRICE = 40;
const MAX_PHOTO = 180;
const MAX_PHOTOS = 24;

export interface PlanSource {
  source: 'file' | 'bundled';
  path: string;
  steps: TwinrentStep[];
  draft: StagedListing | null;
  /** Publish stays blocked. This module never posts a listing. */
  humanGate: true;
}

export interface MarkStepResult {
  source: 'file';
  path: string;
  step: TwinrentStep;
  /** Always false. This module never posts a listing. */
  published: false;
  /** Publish cannot be completed here. */
  humanGate: true;
  receipt: string;
  receiptId: string;
  spend: '$0';
  checklist: Array<{ id: PublishPrepId | 'publish'; status: StepStatus }>;
}

export interface PublishPrepInput {
  title?: string;
  description?: string;
  photos?: string[];
  price?: string;
}

interface LoadedPlan {
  version: number;
  steps: TwinrentStep[];
  draft: StagedListing | null;
}

export function resolveTwinrentRoot(explicit?: string): string {
  const raw = (explicit !== undefined ? explicit : process.env.JEWBOT_PROJECT_ROOT || process.cwd()).trim();
  if (!raw) throw new Error('TwinRent root is empty.');
  const abs = path.resolve(raw);
  if (!fs.existsSync(abs)) throw new Error(`TwinRent root is not a directory: ${abs}`);
  const stat = fs.lstatSync(abs);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`TwinRent root is not a real directory: ${abs}`);
  }
  return fs.realpathSync(abs);
}

export function planFilePath(root?: string): string {
  const project = resolveTwinrentRoot(root);
  return containedPlanPath(project);
}

export function listSteps(root?: string): PlanSource {
  const project = resolveTwinrentRoot(root);
  const file = containedPlanPath(project);
  if (!fs.existsSync(file)) {
    return { source: 'bundled', path: file, steps: bundledPlan().steps, draft: null, humanGate: true };
  }
  const plan = readPlan(file);
  return { source: 'file', path: file, steps: plan.steps.map(cloneStep), draft: plan.draft ? cloneDraft(plan.draft) : null, humanGate: true };
}

export function nextFreeStep(root?: string): { source: PlanSource['source']; path: string; step: TwinrentStep | null } {
  const listed = listSteps(root);
  const step = listed.steps.find((row) => row.status === 'open' && row.id !== 'publish' && !row.blocker) ?? null;
  return { source: listed.source, path: listed.path, step: step ? cloneStep(step) : null };
}

/**
 * Set one status. `publish` cannot become done. Unknown ids and a corrupt
 * file throw before any write. Prep steps (`title`, `description`, `photos`,
 * `price`) must be marked in that order. A done prep step stores its value
 * on the staged draft. Publish stays a human gate.
 */
export function markStep(id: string, status: string, root?: string, value?: string | string[]): MarkStepResult {
  if (!isTwinrentStepId(id)) throw new Error(`Unknown TwinRent step: ${id}`);
  if (!(STEP_STATUSES as readonly string[]).includes(status)) {
    throw new Error('TwinRent status must be open, blocked, or done.');
  }
  const nextStatus = status as StepStatus;
  const project = resolveTwinrentRoot(root);
  const file = containedPlanPath(project);
  if (id === 'publish') {
    const receipt = writeRunReceipt(project, 'blocked', {
      task: 'publish',
      detail: 'Publish stays a human gate. Nothing was posted.',
      followUpId: 'none',
    });
    throw Object.assign(new Error('TwinRent does not publish. The publish step stays blocked.'), {
      receipt: receipt.path,
    });
  }
  const plan = fs.existsSync(file) ? readPlan(file) : freshPlan();
  const row = plan.steps.find((step) => step.id === id);
  if (!row) throw new Error(`Unknown TwinRent step: ${id}`);
  if (nextStatus === 'done' && isPublishPrepId(id)) {
    assertPrepOrder(plan, id);
    applyPrepValue(plan, id, value);
  }
  row.status = nextStatus;
  if (row.id === 'publish') row.status = 'blocked';
  writePlan(project, file, plan);
  const checklist = checklistOf(plan);
  const receipt = writeRunReceipt(project, 'advanced', {
    task: id,
    detail: `${id} is ${row.status}. Publish stays blocked.`,
    checklist: checklist.map((item) => `${item.id}=${item.status}`).join(', '),
  });
  return {
    source: 'file',
    path: file,
    step: cloneStep(row),
    published: false,
    humanGate: true,
    receipt: receipt.path,
    receiptId: receipt.id,
    spend: '$0',
    checklist,
  };
}

/**
 * Walk the publish-prep checklist in order. Each supplied value marks that
 * item done. Publish is never marked done.
 */
export function advancePublishPrep(root?: string, input: PublishPrepInput = {}): MarkStepResult {
  const project = resolveTwinrentRoot(root);
  const file = containedPlanPath(project);
  const plan = fs.existsSync(file) ? readPlan(file) : freshPlan();
  let last: MarkStepResult | null = null;
  for (const id of PUBLISH_PREP_IDS) {
    const row = plan.steps.find((step) => step.id === id);
    if (!row || row.status === 'done') continue;
    const value = prepInputValue(id, input);
    if (value === undefined) break;
    last = markStep(id, 'done', project, value);
  }
  if (last) return last;
  const pending = PUBLISH_PREP_IDS.find((id) => plan.steps.find((step) => step.id === id)?.status !== 'done');
  if (pending) {
    throw new Error(`TwinRent publish-prep needs a ${pending} before it can advance.`);
  }
  const publish = plan.steps.find((step) => step.id === 'publish');
  if (!publish) throw new Error('TwinRent plan is missing the publish gate.');
  publish.status = 'blocked';
  writePlan(project, file, plan);
  const checklist = checklistOf(plan);
  const receipt = writeRunReceipt(project, 'blocked', {
    task: 'publish',
    detail: 'Publish-prep is complete. Publish stays a human gate and was not posted.',
    checklist: checklist.map((item) => `${item.id}=${item.status}`).join(', '),
  });
  return {
    source: 'file',
    path: file,
    step: cloneStep(publish),
    published: false,
    humanGate: true,
    receipt: receipt.path,
    receiptId: receipt.id,
    spend: '$0',
    checklist,
  };
}

/** Persist the local listing note. Does not publish and does not mark publish done. */
export function stageListingDraft(root: string | undefined, facts: string, note: string): { path: string; draft: StagedListing } {
  if (containsListingSecret(facts) || containsListingSecret(note)) {
    throw new Error('TwinRent does not store credentials, keystrokes, or tenant contacts.');
  }
  const project = resolveTwinrentRoot(root);
  const file = containedPlanPath(project);
  const plan = fs.existsSync(file) ? readPlan(file) : freshPlan();
  const draft = plan.draft ?? emptyDraft();
  draft.facts = clip(facts.trim(), MAX_FACTS);
  draft.note = clip(note.trim(), MAX_NOTE);
  draft.updatedAt = new Date().toISOString();
  plan.draft = draft;
  writePlan(project, file, plan);
  return { path: file, draft: cloneDraft(draft) };
}

function prepInputValue(id: PublishPrepId, input: PublishPrepInput): string | string[] | undefined {
  if (id === 'title') return blankToEmpty(input.title) ? input.title : undefined;
  if (id === 'description') return blankToEmpty(input.description) ? input.description : undefined;
  if (id === 'price') return blankToEmpty(input.price) ? input.price : undefined;
  if (id === 'photos') return input.photos && input.photos.length ? input.photos : undefined;
  const neverId: never = id;
  return neverId;
}

function blankToEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function assertPrepOrder(plan: LoadedPlan, id: PublishPrepId): void {
  const index = PUBLISH_PREP_IDS.indexOf(id);
  for (let i = 0; i < index; i += 1) {
    const prevId = PUBLISH_PREP_IDS[i];
    const prev = plan.steps.find((step) => step.id === prevId);
    if (!prev || prev.status !== 'done') {
      throw new Error(`TwinRent publish-prep is ordered. Finish ${prevId} before ${id}.`);
    }
  }
}

function applyPrepValue(plan: LoadedPlan, id: PublishPrepId, value: string | string[] | undefined): void {
  const draft = plan.draft ?? emptyDraft();
  if (id === 'title') {
    draft.title = cleanPrepLine(value, MAX_TITLE, 'title');
  } else if (id === 'description') {
    draft.description = cleanPrepLine(value, MAX_DESCRIPTION, 'description');
  } else if (id === 'price') {
    draft.price = cleanPrepLine(value, MAX_PRICE, 'price');
  } else if (id === 'photos') {
    draft.photos = cleanPhotos(value);
  } else {
    const neverId: never = id;
    throw new Error(`Unknown TwinRent prep step: ${String(neverId)}`);
  }
  const blob = [draft.title, draft.description, draft.price, ...draft.photos].join('\n');
  if (containsListingSecret(blob)) {
    throw new Error('TwinRent does not store credentials, keystrokes, or tenant contacts.');
  }
  draft.updatedAt = new Date().toISOString();
  plan.draft = draft;
}

function cleanPrepLine(value: string | string[] | undefined, max: number, label: string): string {
  if (typeof value !== 'string') throw new Error(`TwinRent publish-prep needs a ${label}.`);
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) throw new Error(`TwinRent publish-prep needs a ${label}.`);
  if (text.length > max) throw new Error(`TwinRent ${label} is too long.`);
  return text;
}

function cleanPhotos(value: string | string[] | undefined): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('TwinRent publish-prep needs a photos list.');
  }
  if (value.length > MAX_PHOTOS) throw new Error(`TwinRent photos are limited to ${MAX_PHOTOS}.`);
  return value.map((item, index) => {
    if (typeof item !== 'string') throw new Error(`TwinRent photo ${index + 1} is not a filename.`);
    const name = item.replace(/\s+/g, ' ').trim();
    if (!name) throw new Error(`TwinRent photo ${index + 1} is empty.`);
    if (name.length > MAX_PHOTO) throw new Error(`TwinRent photo ${index + 1} is too long.`);
    if (name.includes('..') || name.includes('/') || name.includes('\\')) {
      throw new Error(`TwinRent photo ${index + 1} must be a filename, not a path.`);
    }
    return name;
  });
}

function checklistOf(plan: LoadedPlan): Array<{ id: PublishPrepId | 'publish'; status: StepStatus }> {
  const ids: Array<PublishPrepId | 'publish'> = [...PUBLISH_PREP_IDS, 'publish'];
  return ids.map((id) => {
    const row = plan.steps.find((step) => step.id === id);
    const status: StepStatus = id === 'publish' ? 'blocked' : row?.status ?? 'open';
    return { id, status };
  });
}

function writeRunReceipt(
  project: string,
  status: string,
  fields: Record<string, string>,
): { id: string; path: string } {
  return writeModuleReceipt(project, { module: 'twinrent', status, fields });
}

function containedPlanPath(project: string): string {
  const jewbot = path.join(project, '.jewbot');
  const file = path.join(jewbot, FILE_NAME);
  const decision = assertInsideProject(project, file);
  if (!decision.ok) throw new Error(decision.reason);
  if (fs.existsSync(jewbot) && fs.lstatSync(jewbot).isSymbolicLink()) {
    throw new Error('Refusing to follow a symlinked .jewbot directory.');
  }
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) {
    throw new Error('Refusing to follow a symlinked TwinRent plan.');
  }
  return file;
}

function readPlan(file: string): LoadedPlan {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('TwinRent plan is not a regular file. It was left untouched.');
  if (stat.size > MAX_BYTES) throw new Error('TwinRent plan is too large. It was left untouched.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('TwinRent plan is not valid JSON. It was left untouched.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('TwinRent plan is not an object. It was left untouched.');
  }
  const body = parsed as { version?: unknown; steps?: unknown; draft?: unknown; publishPrep?: unknown; humanGates?: unknown };
  if (body.version !== PLAN_FILE_VERSION) {
    throw new Error('TwinRent plan version is not supported. It was left untouched.');
  }
  if (!Array.isArray(body.steps)) throw new Error('TwinRent plan has no steps array. It was left untouched.');
  if (publishMarkedDone(body.publishPrep) || publishMarkedDone(body.humanGates)) {
    throw new Error('TwinRent plan marked publish done. It was left untouched.');
  }
  const bundled = bundledPlan();
  const statusById = new Map<TwinrentStepId, StepStatus>();
  for (const entry of body.steps) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('TwinRent plan step is not an object. It was left untouched.');
    }
    const row = entry as { id?: unknown; status?: unknown };
    if (typeof row.id !== 'string' || !isTwinrentStepId(row.id)) {
      throw new Error('TwinRent plan has an unknown step. It was left untouched.');
    }
    if (typeof row.status !== 'string' || !(STEP_STATUSES as readonly string[]).includes(row.status)) {
      throw new Error('TwinRent plan has a bad status. It was left untouched.');
    }
    if (row.id === 'publish' && row.status === 'done') {
      throw new Error('TwinRent plan marked publish done. It was left untouched.');
    }
    statusById.set(row.id, row.status as StepStatus);
  }
  return {
    version: PLAN_FILE_VERSION,
    steps: bundled.steps.map((step) => {
      const status = statusById.get(step.id) ?? step.status;
      return { ...cloneStep(step), status: step.id === 'publish' ? 'blocked' : status };
    }),
    draft: body.draft === undefined ? null : parseDraft(body.draft),
  };
}

function publishMarkedDone(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const body = value as { publish?: unknown };
  if (body.publish === 'done') return true;
  if (body.publish && typeof body.publish === 'object' && !Array.isArray(body.publish)) {
    return (body.publish as { status?: unknown }).status === 'done';
  }
  return false;
}

function parseDraft(raw: unknown): StagedListing {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('TwinRent draft is not an object. It was left untouched.');
  }
  const row = raw as Record<string, unknown>;
  const draft: StagedListing = {
    facts: optionalLine(row.facts, MAX_FACTS, 'facts'),
    note: optionalLine(row.note, MAX_NOTE, 'note'),
    title: optionalLine(row.title, MAX_TITLE, 'title'),
    description: optionalLine(row.description, MAX_DESCRIPTION, 'description'),
    photos: parsePhotoList(row.photos),
    price: optionalLine(row.price, MAX_PRICE, 'price'),
    updatedAt: typeof row.updatedAt === 'string' && row.updatedAt.trim() ? row.updatedAt : new Date(0).toISOString(),
  };
  const blob = [draft.facts, draft.note, draft.title, draft.description, draft.price, ...draft.photos].join('\n');
  if (containsListingSecret(blob)) {
    throw new Error('TwinRent draft holds a secret. It was left untouched.');
  }
  return draft;
}

function parsePhotoList(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error('TwinRent draft photos are not a list. It was left untouched.');
  if (value.length > MAX_PHOTOS) throw new Error('TwinRent draft photos are too long. It was left untouched.');
  return value.map((item, index) => {
    if (typeof item !== 'string') throw new Error(`TwinRent draft photo ${index + 1} is not a filename. It was left untouched.`);
    const name = item.replace(/\s+/g, ' ').trim();
    if (!name || name.length > MAX_PHOTO || name.includes('..') || name.includes('/') || name.includes('\\')) {
      throw new Error(`TwinRent draft photo ${index + 1} is not a filename. It was left untouched.`);
    }
    return name;
  });
}

function optionalLine(value: unknown, max: number, label: string): string {
  if (value == null) return '';
  if (typeof value !== 'string') throw new Error(`TwinRent draft ${label} is not text. It was left untouched.`);
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length > max) throw new Error(`TwinRent draft ${label} is too long. It was left untouched.`);
  return text;
}

function writePlan(project: string, file: string, plan: LoadedPlan): void {
  const dir = path.join(project, '.jewbot');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Refusing to follow a symlinked .jewbot directory.');
  const payload: Record<string, unknown> = {
    version: PLAN_FILE_VERSION,
    steps: plan.steps.map((step) => ({ id: step.id, status: step.id === 'publish' ? 'blocked' : step.status })),
    publishPrep: checklistOf(plan).reduce<Record<string, StepStatus>>((acc, item) => {
      acc[item.id] = item.status;
      return acc;
    }, {}),
    humanGates: { publish: PUBLISH_GATE },
  };
  if (plan.draft && draftHasText(plan.draft)) payload.draft = publicDraft(plan.draft);
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  const tmp = path.join(dir, `.${FILE_NAME}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function draftHasText(draft: StagedListing): boolean {
  return Boolean(draft.facts || draft.note || draft.title || draft.description || draft.price || draft.photos.length);
}

function publicDraft(draft: StagedListing): StagedListing {
  return {
    facts: draft.facts,
    note: draft.note,
    title: draft.title,
    description: draft.description,
    photos: draft.photos.slice(),
    price: draft.price,
    updatedAt: draft.updatedAt,
  };
}

function freshPlan(): LoadedPlan {
  return { version: PLAN_FILE_VERSION, steps: bundledPlan().steps, draft: null };
}

function emptyDraft(): StagedListing {
  return { facts: '', note: '', title: '', description: '', photos: [], price: '', updatedAt: new Date().toISOString() };
}

function cloneDraft(draft: StagedListing): StagedListing {
  return { ...draft, photos: draft.photos.slice() };
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max);
}

function containsListingSecret(text: string): boolean {
  const q = text.toLowerCase();
  if (/\b(password|passphrase|api[-_ ]?key|secret key|private key|credential)s?\b/.test(q)) return true;
  if (/\b(oauth|bearer|access)\s+token\b/.test(q)) return true;
  if (/\b(keystroke|keystrokes|keylog|key logger|keylogger)\b/.test(q)) return true;
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text)) return true;
  if (/\b(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/.test(text)) return true;
  return false;
}
