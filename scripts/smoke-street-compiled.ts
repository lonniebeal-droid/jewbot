/**
 * Compiled-layout smoke for the Street Trader curriculum (Devin flag on PR #43).
 * Runs a clean build, then loads the curriculum from the COMPILED module in
 * dist/ — not from src/ — and answers a teaching question through it.
 * Proves the curriculum markdown ships beside the compiled code.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

function expect(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const build = spawnSync('npm', ['run', 'build'], { cwd: root, shell: true, stdio: 'pipe', encoding: 'utf8' });
  expect(build.status === 0, `clean build failed: ${(build.stderr || build.stdout || '').slice(-2000)}`);
  const compiledDir = path.join(root, 'dist', 'modules', 'street-trader', 'curriculum');
  const srcDir = path.join(root, 'src', 'modules', 'street-trader', 'curriculum');
  const srcFiles = fs.readdirSync(srcDir).filter((name) => name.endsWith('.md')).sort();
  const distFiles = fs.existsSync(compiledDir)
    ? fs.readdirSync(compiledDir).filter((name) => name.endsWith('.md')).sort()
    : [];
  expect(distFiles.length === srcFiles.length, `compiled curriculum has ${distFiles.length} md files, src has ${srcFiles.length}`);
  expect(distFiles.join() === srcFiles.join(), 'compiled curriculum file list matches src');
  const compiled = require(path.join(root, 'dist', 'modules', 'street-trader', 'curriculum.js')) as typeof import('../src/modules/street-trader/curriculum');
  const sections = compiled.loadCurriculum();
  expect(sections.length === srcFiles.length, `compiled loadCurriculum returned ${sections.length} sections`);
  const taught = await compiled.teachFromCurriculum('How does the 1% rule work?', { embed: null });
  expect(taught.heading === 'MODULE 1 — POSITION SIZING (HOW MUCH TO BUY)', `compiled module cited ${taught.heading}`);
  expect(taught.text.includes('1%'), 'compiled answer mentions the 1% rule');
  console.log('smoke-street-compiled: PASS');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
