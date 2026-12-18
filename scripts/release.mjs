// Ships a version: node scripts/release.mjs 0.1.0-beta.3 "What changed"
// Sets the version, builds the signed installer, commits, tags, pushes and publishes a GitHub
// release with latest.json, which the app's updater reads from the newest release.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const [version, notes] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version ?? "") || !notes) {
  console.error('usage: node scripts/release.mjs <version> "<notes>"');
  process.exit(1);
}
const REPO = "KiarTV/soundboard";
const tag = `v${version}`;
const run = (cmd, env) =>
  execSync(cmd, { stdio: "inherit", env: { ...process.env, ...env } });

const replace = (file, re, to) => {
  const text = readFileSync(file, "utf8");
  if (!re.test(text)) throw new Error(`no version in ${file}`);
  writeFileSync(file, text.replace(re, to));
};
replace(
  "src-tauri/tauri.conf.json",
  /"version": "[^"]+"/,
  `"version": "${version}"`,
);
replace("package.json", /"version": "[^"]+"/, `"version": "${version}"`);
replace(
  "src-tauri/Cargo.toml",
  /^version = "[^"]+"/m,
  `version = "${version}"`,
);

// The private key stays on this PC; losing it means installed apps can't update any more.
run("pnpm tauri build", {
  TAURI_SIGNING_PRIVATE_KEY: join(homedir(), ".tauri", "soundboard.key"),
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
});

const exe = `Soundboard_${version}_x64-setup.exe`;
const dir = "target/release/bundle/nsis";
const latest = join(dir, "latest.json");
writeFileSync(
  latest,
  JSON.stringify(
    {
      version,
      notes,
      pub_date: new Date().toISOString(),
      platforms: {
        "windows-x86_64": {
          signature: readFileSync(join(dir, `${exe}.sig`), "utf8"),
          url: `https://github.com/${REPO}/releases/download/${tag}/${exe}`,
        },
      },
    },
    null,
    2,
  ),
);

// Only the version bump; anything else uncommitted stays out of the release commit.
run(
  "git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml Cargo.lock",
);
run(
  `git commit -q -m "Release ${tag}" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`,
);
run(`git tag -a ${tag} -m "${tag}"`);
run(`git push -q origin main ${tag}`);
writeFileSync(join(dir, "notes.md"), notes);
run(
  `gh release create ${tag} "${join(dir, exe)}" "${latest}" --latest --title "Soundboard ${version}" --notes-file "${join(dir, "notes.md")}"`,
);
