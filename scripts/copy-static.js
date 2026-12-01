// Copy the renderer static files into dist/renderer.
// Cross-platform by design: plain Node fs calls, no shell builtins.
// The previous `mkdir -p ... && cp ...` form fails on Windows, where npm
// runs scripts through cmd.exe (see Codex P1 on PR #10).
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const outDir = path.join(root, "dist", "renderer");
const files = ["index.html", "renderer.js", "editor.js", "composer.js", "git.js", "models.js"];

fs.mkdirSync(outDir, { recursive: true });
for (const file of files) {
  const src = path.join(root, "src", "renderer", file);
  const dest = path.join(outDir, file);
  fs.copyFileSync(src, dest);
  console.log(`copied ${file} -> ${path.relative(root, dest)}`);
}

// Ship the Street Trader curriculum with the compiled module. tsc emits JS
// under dist/ but not Markdown, and curriculumDir() resolves beside the
// compiled module (dist/modules/street-trader/curriculum), so without this
// streetAsk fails ENOENT on every teaching question in a shipped build
// (Devin flag on PR #43). electron-builder packages dist/**/*, so files
// copied here are included in the installer.
const curriculumSrc = path.join(root, 'src', 'modules', 'street-trader', 'curriculum');
const curriculumDest = path.join(root, 'dist', 'modules', 'street-trader', 'curriculum');
fs.mkdirSync(curriculumDest, { recursive: true });
const curriculumFiles = fs.readdirSync(curriculumSrc).filter((name) => name.endsWith('.md'));
if (!curriculumFiles.length) {
  console.error('Street Trader curriculum markdown is missing. Nothing to copy into dist.');
  process.exit(1);
}
for (const file of curriculumFiles) {
  fs.copyFileSync(path.join(curriculumSrc, file), path.join(curriculumDest, file));
}
console.log(`copied ${curriculumFiles.length} curriculum files -> dist/modules/street-trader/curriculum`);

const monacoSrc = path.join(root, "node_modules", "monaco-editor", "min", "vs");const monacoDest = path.join(outDir, "vs");
if (!fs.existsSync(path.join(monacoSrc, "loader.js"))) {
  console.error("monaco-editor/min/vs/loader.js is missing. Install monaco-editor before building.");
  process.exit(1);
}
fs.cpSync(monacoSrc, monacoDest, { recursive: true });
if (!fs.existsSync(path.join(monacoDest, "loader.js"))) {
  console.error("Monaco vs/ was not copied into dist/renderer.");
  process.exit(1);
}
console.log("copied monaco-editor/min/vs -> dist/renderer/vs");
