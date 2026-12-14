// Doc completeness + grounding: every link resolves, every npm script / tool / button named is real in the repo.
import fs from "node:fs"; import path from "node:path"; import url from "node:url";
const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");
const lines = s => s.split("\n").map(x => x.trim()).filter(Boolean);
const repoFiles = new Set(lines(read("tests/fixtures/repo_files.txt")));
const scripts = JSON.parse(read("tests/fixtures/package.json")).scripts;
const tools = new Set(lines(read("tests/fixtures/tool_names.txt")));
const buttons = new Set(lines(read("tests/fixtures/ui_buttons.txt")));
let pass = 0, fail = 0;
const check = (name, cond) => { if (cond) { pass++; console.log("PASS " + name); } else { fail++; console.log("FAIL " + name); } };
const slug = h => h.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-");
const DOCS = { "START_HERE.md": ["The 3-step version", "Where to go next", "The rules Jewbot won't break", "When it acts up"],
  "docs/INSTALL.md": ["What you need", "Fast path", "Windows / the Dell", "Raspberry Pi", "Script switches", "What the script will NOT do"],
  "docs/FIRST_RUN.md": ["Step 1", "Step 2", "Step 3", "Step 4", "Step 5", "Step 6", "Step 7", "Step 8"],
  "docs/BARK_COMMANDS.md": ["Look around", "Change stuff", "Run commands", "SSH", "Workers", "Buttons you'll actually use", "Terminal commands"],
  "docs/README_FRONT_DOOR.md": [] };
const staged = new Set(Object.keys(DOCS).concat(["scripts/setup-jewbot.sh", "scripts/setup-jewbot.ps1"]));
for (const [doc, heads] of Object.entries(DOCS)) {
  check(doc + " exists", fs.existsSync(path.join(ROOT, doc)));
  const txt = read(doc);
  const hs = [...txt.matchAll(/^#+\s+(.*)$/gm)].map(m => m[1]);
  for (const h of heads) check(doc + " has section '" + h + "'", hs.some(x => x.includes(h)));
  for (const m of txt.matchAll(/\]\(([^)\s]+)\)/g)) {
    const link = m[1]; if (/^https?:/.test(link)) continue;
    const [p, anchor] = link.split("#");
    // README_FRONT_DOOR.md is pasted into the root README, so its links are root-relative.
    const base = doc === "docs/README_FRONT_DOOR.md" ? "." : path.posix.dirname(doc);
    const target = path.posix.normalize(path.posix.join(base, p));
    check(doc + " link " + link + " resolves", staged.has(target) || repoFiles.has(target));
    if (anchor && staged.has(target)) check(doc + " anchor #" + anchor, [...read(target).matchAll(/^#+\s+(.*)$/gm)].some(h => slug(h[1]) === anchor));
  }
  for (const m of txt.matchAll(/npm run ([a-z0-9:-]+)/g)) check(doc + " npm script '" + m[1] + "' exists in package.json", m[1] in scripts);
  check(doc + " has no 'TODO'/'lorem'", !/TODO:|FIXME|lorem ipsum/i.test(txt));
}
const bark = read("docs/BARK_COMMANDS.md");
const named = new Set([...bark.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(m => m[1]));
check("BARK names >= 15 real tools", named.size >= 15);
for (const n of named) check("tool '" + n + "' is real in repo", tools.has(n));
const btnSec = bark.split("## Buttons you'll actually use")[1].split("## ")[0];
for (const m of btnSec.matchAll(/\*\*([^*]+)\*\*/g)) for (const b of m[1].split(" / ")) check("button '" + b + "' exists in UI", buttons.has(b.trim()));
const fr = read("docs/FIRST_RUN.md");
check("FIRST_RUN credits PR #47 (budgets/autostart)", /PR #47/.test(fr) && /max_steps/.test(fr) && /Restart Ollama/.test(fr));
check("FIRST_RUN credits PR #46/#48 (workers)", /PR #46/.test(fr) && /PR #48/.test(fr) && /music_generate_metadata/.test(fr));
check("START_HERE warns off JEWBOT_ALLOW_PAID", /Don't set `JEWBOT_ALLOW_PAID`/.test(read("START_HERE.md")));
console.log("-- docs: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
