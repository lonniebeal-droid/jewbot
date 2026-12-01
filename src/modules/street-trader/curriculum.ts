/**
 * Local retrieval over the curriculum markdown that ships with this module.
 * Embeddings go through the M11 helpers (nomic-embed-text on local Ollama).
 * If that call fails, ranking falls back to keywords. Nothing is fetched from Drive.
 */

import * as fs from 'fs';
import * as path from 'path';
import { cosine, embedTexts, EMBED_MODEL } from '../semantic';
import { STREET_DISCLAIMER } from './prompts';

const LOCAL_EMBED_HOST = 'http://127.0.0.1:11434';

export interface CurriculumSection {
  file: string;
  heading: string;
  body: string;
}

export interface CurriculumHit {
  section: CurriculumSection;
  score: number;
  mode: 'embedding' | 'keyword';
}

export interface TeachResult {
  question: string;
  heading: string;
  file: string;
  mode: 'embedding' | 'keyword';
  disclaimer: string;
  text: string;
}

export type CurriculumEmbed = (options: { host: string; input: string[]; model?: string }) => Promise<number[][]>;

const BOOSTS: Array<{ re: RegExp; heading: RegExp; weight: number }> = [
  { re: /position siz|how many shares|1% rule|\bshares\b/, heading: /^MODULE 1\b/, weight: 24 },
  { re: /2:1|2 to 1|reward-to-risk|walk away|daily stop|expectancy/, heading: /^MODULE 2\b/, weight: 24 },
  { re: /\bcandle\b|support|resistance|\bfloor\b|\bceiling\b|\bvolume\b/, heading: /^MODULE 3\b/, weight: 18 },
  { re: /\bscam\b|guaranteed|signal group|pump-and-dump|pump and dump/, heading: /^MODULE 4\b/, weight: 24 },
  { re: /paper trade|while driving|hands-free|\bjournal\b|10:00/, heading: /^MODULE 5\b/, weight: 16 },
  { re: /investing[\s\S]{0,40}trading|trading[\s\S]{0,40}investing/, heading: /^MODULE 0\b/, weight: 24 },
];

let cached: CurriculumSection[] | undefined;

export function curriculumDir(): string {
  return path.join(__dirname, 'curriculum');
}

export function loadCurriculum(): CurriculumSection[] {
  if (cached) return cached;
  const dir = curriculumDir();
  const names = fs.readdirSync(dir).filter((name) => name.endsWith('.md')).sort();
  const sections: CurriculumSection[] = [];
  for (const file of names) {
    const raw = fs.readFileSync(path.join(dir, file), 'utf8');
    const match = raw.match(/^##\s+(.+)$/m);
    const heading = (match?.[1] || file.replace(/\.md$/, '')).trim();
    sections.push({ file, heading, body: raw });
  }
  cached = sections;
  return sections;
}

// Common question words carry no signal about which module answers the
// question, and substring matching lets them hit inside unrelated words
// ("the" inside "together"). Score whole content words only (Devin flag
// on PR #43: "What is the difference between investing and trading?"
// cited Module 6 Practice Drills instead of Module 0).
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with',
  'how', 'what', 'when', 'where', 'why', 'who', 'which', 'does', 'do',
  'did', 'is', 'are', 'was', 'were', 'can', 'could', 'should', 'would',
  'you', 'your', 'i', 'me', 'my', 'it', 'its', 'this', 'that', 'these',
  'those', 'between', 'about', 'tell', 'explain', 'please', 'than', 'then',
  'there', 'here', 'from', 'into', 'over', 'under', 'after', 'before',
]);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countWholeWord(haystack: string, word: string): number {
  const matches = haystack.match(new RegExp(`\\b${escapeRegExp(word)}\\b`, 'g'));
  return matches ? matches.length : 0;
}

function tokens(question: string): string[] {
  const found = question.toLowerCase().match(/[a-z0-9%:+-]+/g) || [];
  return found.filter(
    (word) => (word.length > 2 || word === '1%' || word === '2:1') && !STOPWORDS.has(word),
  );
}

export function keywordScore(question: string, section: CurriculumSection): number {
  const q = question.toLowerCase();
  const heading = section.heading.toLowerCase();
  const body = section.body.toLowerCase();
  let score = 0;
  for (const word of tokens(question)) {
    if (countWholeWord(heading, word) > 0) score += 6;
    score += Math.min(countWholeWord(body, word), 6);
  }
  for (const boost of BOOSTS) {
    if (boost.re.test(q) && boost.heading.test(section.heading)) score += boost.weight;
  }
  return score;
}

function bestKeyword(question: string, sections: CurriculumSection[]): CurriculumHit {
  let pick = sections[0];
  let score = -1;
  for (const section of sections) {
    const next = keywordScore(question, section);
    if (next > score) {
      score = next;
      pick = section;
    }
  }
  return { section: pick, score, mode: 'keyword' };
}

function splitSubsections(body: string): Array<{ heading: string; body: string }> {
  const text = body.replace(/^##[^\n]*\n/, '').trim();
  const parts = text.split(/^### /m).filter((part) => part.trim().length > 0);
  if (parts.length <= 1) return [{ heading: '', body: text }];
  return parts.map((part) => {
    const newline = part.indexOf('\n');
    const heading = (newline === -1 ? part : part.slice(0, newline)).trim();
    const subBody = (newline === -1 ? '' : part.slice(newline + 1)).trim();
    return { heading, body: subBody };
  });
}

// Pick the subsection of the winning module that best answers the question,
// instead of always excerpting the module's opening (Devin flag on PR #43:
// the fraud question cited Module 4's signal-groups opening, not the
// reporting links in 4.9). When the question asks where to report, the
// reporting subsection wins outright. Falls back to the module opening
// when no subsection scores.
function pickExcerpt(question: string, section: CurriculumSection): string {
  const subsections = splitSubsections(section.body);
  if (subsections.length <= 1) return subsections[0]?.body.slice(0, 700) || '';
  const asksToReport = /\breport\b|\bcomplaint\b/i.test(question);
  let best = subsections[0];
  let bestScore = -1;
  for (const sub of subsections) {
    let score = keywordScore(question, { file: section.file, heading: sub.heading, body: sub.body });
    if (asksToReport && /report/i.test(sub.heading)) score += 12;
    if (score > bestScore) {
      bestScore = score;
      best = sub;
    }
  }
  if (bestScore <= 0) return subsections[0].body.slice(0, 700);
  const text = best.heading ? `${best.heading}\n\n${best.body}` : best.body;
  return text.trim().slice(0, 700);
}

function rankedEmbeddings(questionVector: number[], rows: number[][], sections: CurriculumSection[]): CurriculumHit | null {
  let best = -1;
  let second = -1;
  let pick = 0;
  rows.forEach((vector, index) => {
    const score = cosine(questionVector, vector);
    if (score > best) {
      second = best;
      best = score;
      pick = index;
    } else if (score > second) {
      second = score;
    }
  });
  if (best <= 0 || best - second < 0.02) return null;
  return { section: sections[pick], score: best, mode: 'embedding' };
}

export async function retrieveCurriculum(
  question: string,
  options?: { embed?: CurriculumEmbed | null; host?: string },
): Promise<CurriculumHit> {
  const q = question.trim();
  if (!q) throw new Error('A curriculum question is required.');
  const sections = loadCurriculum();
  if (!sections.length) throw new Error('The Street Trader curriculum files are missing.');
  const keyword = bestKeyword(q, sections);
  if (options?.embed === null) return keyword;
  const embed = options?.embed || embedTexts;
  try {
    const input = [q, ...sections.map((section) => `${section.heading}\n${section.body}`.slice(0, 2000))];
    const vectors = await embed({
      host: options?.host || LOCAL_EMBED_HOST,
      input,
      model: EMBED_MODEL,
    });
    const embedded = rankedEmbeddings(vectors[0] || [], vectors.slice(1), sections);
    return embedded || keyword;
  } catch {
    return keyword;
  }
}

export async function teachFromCurriculum(
  question: string,
  options?: { embed?: CurriculumEmbed | null; host?: string },
): Promise<TeachResult> {
  const hit = await retrieveCurriculum(question, options);
  const excerpt = pickExcerpt(question, hit.section);
  const text = [
    STREET_DISCLAIMER,
    '',
    `Cited section: ${hit.section.heading}`,
    `Source file: curriculum/${hit.section.file}`,
    '',
    excerpt,
    '',
    'Education only. This is not a promise of profit, not a ticker, and not an order.',
  ].join('\n');
  return {
    question: question.trim(),
    heading: hit.section.heading,
    file: hit.section.file,
    mode: hit.mode,
    disclaimer: STREET_DISCLAIMER,
    text,
  };
}
