/**
 * Draft DistroKid titles and release notes from local Suno export filenames.
 *
 * Ollama stays on the local host after assertLocalSpendOnly. DistroKid login,
 * Spotify login, and payment are recorded as blocked human gates. This file
 * does not log in, upload, or spend.
 */

import * as fs from 'fs';
import * as path from 'path';
import { chatOnce, type OllamaConfig } from '../llm/ollama';
import { resolveModuleStore, writeModuleReceipt } from '../receipts';
import { assertMusicDraftLocal } from './draft';
import {
  blockedMetadataGates,
  humanGateFromFlags,
  loadMusicQueue,
  saveGeneratedMetadata,
  type MusicGateFlags,
  type MusicGeneratedMetadata,
  type MusicMetadataTrack,
} from './queue';

const AUDIO_EXT = new Set(['.mp3', '.wav', '.flac', '.m4a', '.ogg', '.aiff', '.aif']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'coverage']);
const MAX_FILES = 50;
const MAX_DEPTH = 8;
const MAX_TITLE = 200;
const MAX_NOTES = 4_000;

export interface MusicMetadataRequest extends MusicGateFlags {
  storeRoot?: string;
  /** Directory scanned for Suno exports. Defaults to the store root. */
  projectRoot?: string;
  config?: Partial<OllamaConfig>;
  signal?: AbortSignal;
}

export interface MusicMetadataResult {
  module: 'music-release';
  tool: 'music_generate_metadata';
  spend: '$0';
  status: 'drafted' | 'blocked';
  /** Login and payment stay blocked even when titles were drafted. */
  humanGate: true;
  sourceFiles: string[];
  tracks: MusicMetadataTrack[];
  releaseNotes: string;
  gates: MusicGeneratedMetadata['humanGates'];
  receipt: string;
  receiptId: string;
  path: string;
}

/** Audio filenames under a `suno` directory, or otherwise named as Suno exports. */
export function listSunoExports(projectRoot: string): string[] {
  const root = resolveModuleStore(projectRoot);
  const suno: string[] = [];
  const other: string[] = [];
  walkAudio(root, root, suno, other, 0);
  const picked = (suno.length ? suno : other).slice(0, MAX_FILES);
  if (!picked.length) throw new Error('No Suno export filenames were found in the project.');
  return picked;
}

export function metadataPrompt(files: string[]): string {
  return [
    'Draft DistroKid track titles and release notes from these local Suno export filenames.',
    'Reply with JSON only: {"titles":["..."],"releaseNotes":"..."}',
    'One title per file, same order.',
    'Write 2 to 4 sentences a listener could read.',
    'Do not claim the release was uploaded, pitched, logged in, or paid for.',
    'Do not invent store links or login steps.',
    '',
    'Files:',
    ...files.map((file, index) => `${index + 1}. ${file}`),
  ].join('\n');
}

/**
 * music_generate_metadata. Reads filenames, drafts on local Ollama, writes
 * `.jewbot/music-release.json`. A login, upload, or payment request does not
 * call Ollama and does not clear a blocked gate.
 */
export async function musicGenerateMetadata(request: MusicMetadataRequest = {}): Promise<MusicMetadataResult> {
  const store = resolveModuleStore(request.storeRoot ?? request.projectRoot);
  const project = resolveModuleStore(request.projectRoot ?? request.storeRoot);
  const gate = humanGateFromFlags(request);
  if (gate) return blockMetadata(store, gate);

  let files: string[];
  try {
    files = listSunoExports(project);
  } catch (err) {
    failReceipt(store, err);
    throw err;
  }
  let cfg;
  try {
    cfg = assertMusicDraftLocal(request.config);
  } catch (err) {
    failReceipt(store, err);
    throw err;
  }
  let raw = '';
  try {
    raw = (await chatOnce([{ role: 'user', content: metadataPrompt(files) }], cfg, { signal: request.signal })).trim();
  } catch (err) {
    failReceipt(store, err);
    throw err;
  }
  const drafted = parseModelDraft(raw, files);
  const saved = saveGeneratedMetadata(store, {
    generatedAt: new Date().toISOString(),
    spend: '$0',
    sourceFiles: files,
    tracks: drafted.tracks,
    releaseNotes: drafted.releaseNotes,
    humanGates: blockedMetadataGates(),
  });
  const receipt = writeModuleReceipt(store, {
    module: 'music-release',
    status: 'drafted',
    fields: {
      task: 'music_generate_metadata',
      sourceFiles: saved.sourceFiles.join(', '),
      titles: saved.tracks.map((track) => track.title).join(', '),
      distrokidLogin: 'blocked',
      spotifyLogin: 'blocked',
      payment: 'blocked',
      detail: 'Drafted DistroKid titles and release notes on local Ollama. Login and payment stay human gates.',
    },
  });
  return resultOf('drafted', saved, receipt);
}

function failReceipt(store: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  writeModuleReceipt(store, {
    module: 'music-release',
    status: 'failed',
    fields: {
      task: 'music_generate_metadata',
      detail: clip(message, 300),
      distrokidLogin: 'blocked',
      spotifyLogin: 'blocked',
      payment: 'blocked',
    },
  });
}

function blockMetadata(store: string, gate: string): MusicMetadataResult {
  const queue = loadMusicQueue(store);
  const previous = queue.metadata;
  const saved = saveGeneratedMetadata(store, {
    generatedAt: previous?.generatedAt || new Date().toISOString(),
    spend: '$0',
    sourceFiles: previous?.sourceFiles.slice() ?? [],
    tracks: previous?.tracks.map((track) => ({ file: track.file, title: track.title })) ?? [],
    releaseNotes: previous?.releaseNotes ?? '',
    humanGates: blockedMetadataGates(),
  });
  const receipt = writeModuleReceipt(store, {
    module: 'music-release',
    status: 'blocked',
    fields: {
      task: 'music_generate_metadata',
      detail: gate,
      distrokidLogin: 'blocked',
      spotifyLogin: 'blocked',
      payment: 'blocked',
    },
  });
  return resultOf('blocked', saved, receipt);
}

function resultOf(
  status: MusicMetadataResult['status'],
  saved: MusicGeneratedMetadata,
  receipt: { id: string; path: string },
): MusicMetadataResult {
  return {
    module: 'music-release',
    tool: 'music_generate_metadata',
    spend: '$0',
    status,
    humanGate: true,
    sourceFiles: saved.sourceFiles,
    tracks: saved.tracks,
    releaseNotes: saved.releaseNotes,
    gates: saved.humanGates,
    receipt: receipt.path,
    receiptId: receipt.id,
    path: '.jewbot/music-release.json',
  };
}

function parseModelDraft(text: string, files: string[]): { tracks: MusicMetadataTrack[]; releaseNotes: string } {
  const parsed = extractJson(text);
  const titles = Array.isArray(parsed?.titles)
    ? parsed.titles.map((item) => (typeof item === 'string' ? item : ''))
    : [];
  const notes = typeof parsed?.releaseNotes === 'string' ? parsed.releaseNotes.trim() : '';
  const tracks = files.map((file, index) => {
    const modelTitle = (titles[index] || '').replace(/\s+/g, ' ').trim();
    return { file, title: clip(modelTitle || titleFromFile(file), MAX_TITLE) };
  });
  const releaseNotes = clip(notes || 'Local notes drafted from Suno filenames. Nothing was uploaded or paid.', MAX_NOTES);
  return { tracks, releaseNotes };
}

function extractJson(text: string): { titles?: unknown; releaseNotes?: unknown } | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as { titles?: unknown; releaseNotes?: unknown };
  } catch {
    return null;
  }
}

function titleFromFile(file: string): string {
  const base = path.posix.basename(file).replace(/\.[^.]+$/, '');
  const words = base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return 'Untitled';
  return words.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function isSunoPath(rel: string): boolean {
  const parts = rel.split('/');
  const base = parts[parts.length - 1] || '';
  return parts.some((part) => part.toLowerCase() === 'suno') || base.toLowerCase().includes('suno');
}

function walkAudio(dir: string, root: string, suno: string[], other: string[], depth: number): void {
  if (depth > MAX_DEPTH || suno.length >= MAX_FILES) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const dirs: string[] = [];
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) dirs.push(entry.name);
      continue;
    }
    if (entry.isFile() && !looksSecretName(entry.name)) files.push(entry.name);
  }
  // Visit a suno directory before unrelated audio can fill the fallback list.
  dirs.sort((a, b) => Number(b.toLowerCase() === 'suno') - Number(a.toLowerCase() === 'suno'));
  for (const name of dirs) {
    walkAudio(path.join(dir, name), root, suno, other, depth + 1);
    if (suno.length >= MAX_FILES) return;
  }
  for (const name of files) {
    if (!AUDIO_EXT.has(path.extname(name).toLowerCase())) continue;
    const rel = path.relative(root, path.join(dir, name)).split(path.sep).join('/');
    if (!rel || rel.startsWith('..') || rel.startsWith('/')) continue;
    if (isSunoPath(rel)) {
      if (suno.length < MAX_FILES) suno.push(rel);
    } else if (other.length < MAX_FILES) {
      other.push(rel);
    }
  }
}

function looksSecretName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (lower === 'id_rsa' || lower === 'id_ed25519') return true;
  return lower.endsWith('.pem') || lower.endsWith('.key');
}

function clip(text: string, max: number): string {
  const flat = text.trim();
  if (flat.length <= max) return flat;
  return flat.slice(0, max);
}
