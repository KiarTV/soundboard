#!/usr/bin/env node
/* global process */
// Project memory in this repo's Obsidian vault. Standard project vault, from Kiar's brain
// (Brain/setup/project-vault). Same file in every project; only CONFIG differs.
//
//   node scripts/vault.mjs context          print memory for Claude (SessionStart hook)
//   node scripts/vault.mjs log <text>       add a line to today's session note
//   node scripts/vault.mjs next <text>      add a line under "Next" in today's note
//   node scripts/vault.mjs adr <title>      create the next NNNN-title.md decision
//   node scripts/vault.mjs check            broken links, notes missing from Home.md, sizes
//
// No dependencies; plain Node. `context` never fails: a broken vault must not block a
// Claude Code session from starting.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------- per-project settings ----------
const CONFIG = {
  vault: "docs", // vault folder, relative to the repo root
  decisions: "decisions", // ADR folder inside the vault, or a single .md file (e.g. "game/Decisions.md")
  skip: ["templates", "raw"], // folders `check` ignores (references, templates)
};
// ------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VAULT = path.join(ROOT, CONFIG.vault);
const MEMORY = path.join(VAULT, "memory");
const SESSIONS = path.join(VAULT, "sessions");
const DECISIONS = path.join(VAULT, CONFIG.decisions);
const TEMPLATES = path.join(VAULT, "templates");
const INDEX = path.join(VAULT, "Home.md");

const LIMITS = {
  total: 12000, // whole context block, characters
  note: 2500, // one injected memory note
  session: 1800, // one session note
  sessions: 2, // how many recent session notes
};

const read = (file) => {
  try {
    return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
};

const list = (dir, ext = ".md") => {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(ext))
      .sort();
  } catch {
    return [];
  }
};

function walk(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.name.endsWith(".md")) out.push(full);
  }
  return out;
}

function parse(text) {
  const meta = {};
  let body = text;
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (m) {
    body = text.slice(m[0].length);
    for (const line of m[1].split("\n")) {
      const kv = line.match(/^([\w-]+):\s*(.*)$/);
      if (kv) meta[kv[1]] = kv[2].trim();
    }
  }
  return { meta, body: body.trim() };
}

function clip(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max).replace(/\n[^\n]*$/, "") + "\n… (cut, open the file for the rest)";
}

const pad = (n) => String(n).padStart(2, "0");
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function now() {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const rel = (file) => path.relative(ROOT, file).split(path.sep).join("/");
const relVault = (file) => path.relative(VAULT, file).split(path.sep).join("/");

// ---------- context ----------

function context() {
  const out = [];
  out.push(`# Project memory (Obsidian vault in ${CONFIG.vault}/)`);
  out.push(
    "Loaded by the SessionStart hook. Rules for reading and writing it: the `vault` skill " +
      "(.claude/skills/vault/SKILL.md). " +
      `Every note is listed in ${CONFIG.vault}/Home.md; open only what the task needs. ` +
      `After each milestone: node scripts/vault.mjs log "..." and update ${CONFIG.vault}/memory/now.md.`,
  );

  const always = [];
  const others = [];
  for (const f of list(MEMORY)) {
    const text = read(path.join(MEMORY, f));
    if (text === null) continue;
    const { meta, body } = parse(text);
    const entry = { file: path.join(MEMORY, f), meta, body };
    (meta.inject === "always" ? always : others).push(entry);
  }
  // now.md first, the rest alphabetical
  always.sort((a, b) => (a.file.endsWith("now.md") ? -1 : b.file.endsWith("now.md") ? 1 : 0));

  for (const n of always) {
    out.push(`\n## ${rel(n.file)}${n.meta.updated ? ` (updated ${n.meta.updated})` : ""}`);
    out.push(clip(n.body.replace(/^# .*\n+/, ""), LIMITS.note));
  }

  if (others.length) {
    out.push("\n## Other memory notes (read when relevant)");
    for (const n of others) out.push(`- ${rel(n.file)} — ${n.meta.description || "(no description)"}`);
  }

  const sessions = list(SESSIONS).slice(-LIMITS.sessions).reverse();
  if (sessions.length) {
    out.push("\n## Recent sessions");
    for (const f of sessions) {
      const { body } = parse(read(path.join(SESSIONS, f)) || "");
      out.push(`\n### ${rel(path.join(SESSIONS, f))}`);
      out.push(clip(body.replace(/^# .*\n+/, ""), LIMITS.session));
    }
  }

  if (CONFIG.decisions.endsWith(".md")) {
    out.push(`\n## Decisions: ${rel(DECISIONS)} (read it before changing related things)`);
  } else {
    const adrs = list(DECISIONS);
    if (adrs.length) {
      out.push(`\n## Decisions (${rel(DECISIONS)} — read the file before changing related code)`);
      for (const f of adrs) {
        const text = read(path.join(DECISIONS, f)) || "";
        const title = text.match(/^#\s+(.*)$/m)?.[1] ?? f;
        const status = text.match(/Status:\s*([\w-]+)/i)?.[1] ?? "";
        out.push(`- ${title}${status && status !== "accepted" ? ` [${status}]` : ""}`);
      }
    }
  }

  let text = out.join("\n");
  if (text.length > LIMITS.total) text = clip(text, LIMITS.total);
  process.stdout.write(text + "\n");
}

// ---------- session notes ----------

function sessionFile() {
  fs.mkdirSync(SESSIONS, { recursive: true });
  const date = today();
  const file = path.join(SESSIONS, `${date}.md`);
  if (!fs.existsSync(file)) {
    const tpl =
      read(path.join(TEMPLATES, "session.md")) ||
      "---\ntype: session\ndate: {{date}}\n---\n# {{date}}\n\n## Log\n\n## Next\n";
    fs.writeFileSync(file, tpl.replaceAll("{{date}}", date));
  }
  return file;
}

function addUnder(heading, line) {
  const file = sessionFile();
  let text = read(file);
  const lines = text.split("\n");
  let i = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (i === -1) {
    lines.push("", `## ${heading}`);
    i = lines.length - 1;
  }
  let end = lines.findIndex((l, j) => j > i && /^##\s/.test(l));
  if (end === -1) end = lines.length;
  const section = lines.slice(i + 1, end).filter((l) => l.trim() !== "-");
  while (section.length && section[section.length - 1].trim() === "") section.pop();
  section.push(line);
  const after = lines.slice(end);
  text = [...lines.slice(0, i + 1), ...section, ...(after.length ? ["", ...after] : [])].join("\n");
  fs.writeFileSync(file, text.replace(/\n*$/, "\n"));
  process.stdout.write(`${rel(file)}: ${line}\n`);
}

// ---------- ADRs ----------

function adr(title) {
  if (CONFIG.decisions.endsWith(".md")) {
    throw new Error(`decisions are a table in ${rel(DECISIONS)}: add a row there instead`);
  }
  fs.mkdirSync(DECISIONS, { recursive: true });
  const nums = list(DECISIONS)
    .map((f) => parseInt(f.slice(0, 4), 10))
    .filter((n) => !Number.isNaN(n));
  const num = String((nums.length ? Math.max(...nums) : 0) + 1).padStart(4, "0");
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .slice(0, 60);
  const file = path.join(DECISIONS, `${num}-${slug}.md`);
  const tpl =
    read(path.join(TEMPLATES, "decision.md")) ||
    "# NNNN: {{title}}\n\nDate: {{date}} · Status: accepted\n\n## Context\n\n## Decision\n\n## Consequences\n";
  fs.writeFileSync(
    file,
    tpl.replace("NNNN", num).replaceAll("{{title}}", title).replaceAll("{{date}}", today()),
    { flag: "wx" },
  );
  process.stdout.write(rel(file) + "\n");
}

// ---------- check ----------

function check() {
  const skip = new Set([...CONFIG.skip, ".obsidian"]);
  const files = walk(VAULT).filter((f) => !skip.has(relVault(f).split("/")[0]));
  const names = new Set(files.map((f) => path.basename(f, ".md")));
  const home = read(INDEX) || "";
  const problems = [];
  if (!home) problems.push(`${rel(INDEX)} is missing (the index of every note)`);

  for (const f of files) {
    const text = read(f) || "";
    const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
    for (const m of prose.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)) {
      const target = m[1].trim().split("/").pop();
      if (!names.has(target)) problems.push(`${rel(f)}: broken link [[${m[1]}]]`);
    }
    const top = relVault(f).split("/")[0];
    const name = path.basename(f, ".md");
    const autoListed =
      ["sessions", "decisions", "memory"].includes(top) || f === INDEX || ["CLAUDE", "README"].includes(name);
    if (home && !autoListed && !home.includes(`[[${name}]]`) && !home.includes(`[[${name}|`)) {
      problems.push(`${rel(f)}: not listed in Home.md`);
    }
    const lines = text.split("\n").length;
    if (top !== "decisions" && top !== "sessions" && lines > 120) problems.push(`${rel(f)}: ${lines} lines (split it)`);
  }

  let injected = 0;
  for (const f of list(MEMORY)) {
    const { meta, body } = parse(read(path.join(MEMORY, f)) || "");
    if (meta.inject === "always") injected += body.length;
  }
  process.stdout.write(
    `${files.length} notes; injected memory ${injected} chars ≈ ${Math.round(injected / 4)} tokens\n`,
  );
  for (const p of problems) process.stdout.write(`- ${p}\n`);
  if (problems.length) process.exitCode = 1;
  else process.stdout.write("ok\n");
}

// ---------- main ----------

const [cmd, ...rest] = process.argv.slice(2);
const arg = rest.join(" ").trim();

try {
  if (cmd === "context") context();
  else if (cmd === "log" && arg) addUnder("Log", `- ${now()} ${arg}`);
  else if (cmd === "next" && arg) addUnder("Next", `- ${arg}`);
  else if (cmd === "adr" && arg) adr(arg);
  else if (cmd === "check") check();
  else {
    process.stderr.write(
      "usage: node scripts/vault.mjs context | log <text> | next <text> | adr <title> | check\n",
    );
    process.exit(2);
  }
} catch (err) {
  process.stderr.write(`vault: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(cmd === "context" ? 0 : 1);
}
