/**
 * One review for many agent edits. Accept or reject a file or a hunk.
 * Apply writes the accepted text. Undo restores every file from that apply.
 */

import { structuredPatch } from 'diff';
import type { FileWorkspace } from '../files';

export type HunkDecision = 'pending' | 'accept' | 'reject';

export interface ComposerHunk {
  id: string;
  path: string;
  search: string;
  replace: string;
  decision: HunkDecision;
  /** 0-based line index in the staged original where this hunk starts. */
  oldIndex: number;
  /** Lines of the staged original this hunk replaces (0 for a pure insertion). */
  oldCount: number;
  /** Lines this hunk puts in their place. */
  newLines: string[];
  /** The hunk's new side ends the file without a trailing newline. */
  newNoNewline: boolean;
}

export interface ComposerFile {
  path: string;
  original: string;
  hunks: ComposerHunk[];
  /** True when the file did not exist when it was staged (an agent edit that creates it). */
  created?: boolean;
  /** Where the entry came from. Agent entries are proposals the agent staged for review. */
  source?: 'editor' | 'agent';
}

interface UndoSnap {
  path: string;
  previous: string;
  /** The file did not exist before the apply, so undo removes it again. */
  created: boolean;
  /** Text the apply wrote, so undo refuses to clobber a later human edit. */
  written: string;
}

/** Split text into lines, remembering whether it ended with a newline. */
function splitLines(text: string): { lines: string[]; newline: boolean } {
  if (text === '') return { lines: [], newline: true };
  const newline = text.endsWith('\n');
  const body = newline ? text.slice(0, -1) : text;
  return { lines: body.split('\n'), newline };
}

export class ComposerBatch {
  readonly files: ComposerFile[] = [];
  private undoSnaps: UndoSnap[] | null = null;
  private seq = 0;

  addFile(filePath: string, original: string, proposed: string, meta?: { created?: boolean; source?: 'editor' | 'agent' }): ComposerFile {
    const path = filePath.trim().replace(/\\/g, '/');
    const patch = structuredPatch(path, path, original, proposed, '', '', { context: 0 });
    const hunks: ComposerHunk[] = patch.hunks.map((hunk) => {
      this.seq += 1;
      const oldLines: string[] = [];
      const newLines: string[] = [];
      let newNoNewline = false;
      let lastSide: 'old' | 'new' | 'both' = 'both';
      for (const line of hunk.lines) {
        if (line.startsWith('\\')) {
          // "\ No newline at end of file" describes the line before it.
          if (lastSide !== 'old') newNoNewline = true;
          continue;
        }
        if (line.startsWith('+')) {
          newLines.push(line.slice(1));
          lastSide = 'new';
        } else if (line.startsWith('-')) {
          oldLines.push(line.slice(1));
          lastSide = 'old';
        } else {
          oldLines.push(line.slice(1));
          newLines.push(line.slice(1));
          lastSide = 'both';
        }
        if (lastSide !== 'old') newNoNewline = false;
      }
      return {
        id: `hunk_${this.seq}`,
        path,
        search: oldLines.join('\n'),
        replace: newLines.join('\n'),
        decision: 'pending',
        oldIndex: Math.max(0, hunk.oldStart - 1),
        oldCount: hunk.oldLines,
        newLines,
        newNoNewline,
      };
    });
    const file: ComposerFile = { path, original, hunks, created: meta?.created === true, source: meta?.source ?? 'editor' };
    this.files.push(file);
    return file;
  }

  /**
   * Stage an agent proposal for review. Nothing is written here.
   * A second proposal for the same path replaces the earlier staged one,
   * because the agent proposes against the file on disk, not against its
   * own earlier unapplied proposal.
   */
  stageAgentEdit(filePath: string, original: string, proposed: string, created = false): ComposerFile {
    const path = filePath.trim().replace(/\\/g, '/');
    const at = this.files.findIndex((row) => row.path === path);
    if (at >= 0) this.files.splice(at, 1);
    return this.addFile(path, original, proposed, { created, source: 'agent' });
  }

  /** Drop every staged file. Does not touch the disk or the undo snapshot. */
  clear(): void {
    this.files.length = 0;
  }

  acceptFile(filePath: string): void {
    this.setFile(filePath, 'accept');
  }

  rejectFile(filePath: string): void {
    this.setFile(filePath, 'reject');
  }

  acceptHunk(id: string): void {
    this.hunk(id).decision = 'accept';
  }

  rejectHunk(id: string): void {
    this.hunk(id).decision = 'reject';
  }

  /**
   * The staged original with the accepted hunks applied, by line position.
   * Positions come from the diff itself, so a pure insertion lands where the
   * diff put it, repeated lines are not confused, and the trailing newline
   * (or its absence) is kept.
   */
  composed(filePath: string): string {
    const file = this.file(filePath);
    const accepted = file.hunks.filter((hunk) => hunk.decision === 'accept');
    if (!accepted.length) return file.original;
    const { lines, newline: originalNewline } = splitLines(file.original);
    let newline = originalNewline;
    // Apply from the bottom so earlier positions stay valid.
    const ordered = [...accepted].sort((a, b) => b.oldIndex - a.oldIndex);
    for (const hunk of ordered) {
      if (hunk.oldIndex + hunk.oldCount > lines.length) {
        throw new Error(`Hunk ${hunk.id} no longer matches ${file.path}`);
      }
      const reachesEnd = hunk.oldIndex + hunk.oldCount >= lines.length;
      lines.splice(hunk.oldIndex, hunk.oldCount, ...hunk.newLines);
      if (reachesEnd) newline = !hunk.newNoNewline;
    }
    if (!lines.length) return '';
    return lines.join('\n') + (newline ? '\n' : '');
  }

  /** Current text on disk, or null when the file does not exist. */
  private async currentText(files: FileWorkspace, rel: string): Promise<string | null> {
    try {
      return await files.read(rel);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || (err instanceof Error && /ENOENT|no such file/i.test(err.message))) return null;
      throw err;
    }
  }

  async apply(files: FileWorkspace): Promise<{ written: string[] }> {
    const snaps: UndoSnap[] = [];
    const written: string[] = [];
    const targets = this.files.filter((file) => file.hunks.some((hunk) => hunk.decision === 'accept'));
    // Check every accepted file before writing any, so a stale proposal
    // cannot leave the batch half applied.
    const planned: Array<{ file: ComposerFile; next: string }> = [];
    for (const file of targets) {
      const next = this.composed(file.path);
      const current = await this.currentText(files, file.path);
      const unchangedOnDisk = file.created ? current === null : current === file.original;
      if (!unchangedOnDisk) {
        throw new Error(`${file.path} changed on disk after it was staged. Nothing was written. Clear the batch and stage it again.`);
      }
      planned.push({ file, next });
    }
    for (const { file, next } of planned) {
      const preview = await files.proposeEdit(file.path, next);
      if (!preview.unchanged) await files.applyEdit(preview, true);
      snaps.push({ path: file.path, previous: file.original, created: file.created === true, written: next });
      written.push(file.path);
      file.original = next;
      file.created = false;
      for (const hunk of file.hunks) {
        if (hunk.decision === 'accept') hunk.decision = 'reject';
      }
    }
    this.undoSnaps = snaps;
    return { written };
  }

  /** One undo puts every file from the last apply back. */
  async undo(files: FileWorkspace): Promise<{ restored: string[] }> {
    if (!this.undoSnaps) throw new Error('Nothing to undo');
    const restored: string[] = [];
    for (const snap of this.undoSnaps) {
      const current = await this.currentText(files, snap.path);
      if (current !== snap.written) {
        throw new Error(`${snap.path} changed after the batch was applied. Undo left it alone.`);
      }
    }
    for (const snap of this.undoSnaps) {
      if (snap.created) {
        await files.removeCreated(snap.path, snap.written);
        restored.push(snap.path);
        const at = this.files.findIndex((row) => row.path === snap.path);
        if (at >= 0) this.files.splice(at, 1);
        continue;
      }
      const preview = await files.proposeEdit(snap.path, snap.previous);
      if (!preview.unchanged) await files.applyEdit(preview, true);
      const file = this.files.find((row) => row.path === snap.path);
      if (file) file.original = snap.previous;
      restored.push(snap.path);
    }
    this.undoSnaps = null;
    return { restored };
  }

  private setFile(filePath: string, decision: HunkDecision): void {
    for (const hunk of this.file(filePath).hunks) hunk.decision = decision;
  }

  private file(filePath: string): ComposerFile {
    const path = filePath.trim().replace(/\\/g, '/');
    const file = this.files.find((row) => row.path === path);
    if (!file) throw new Error(`Composer has no file ${path}`);
    return file;
  }

  private hunk(id: string): ComposerHunk {
    for (const file of this.files) {
      const hunk = file.hunks.find((row) => row.id === id);
      if (hunk) return hunk;
    }
    throw new Error(`Unknown hunk ${id}`);
  }
}
