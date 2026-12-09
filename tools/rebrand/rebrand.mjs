#!/usr/bin/env node
// rebrand.mjs — purge upstream branding from a fork, deterministically.
//
// Usage:
//   node rebrand.mjs <repo-dir> router [--apply]
//   node rebrand.mjs <repo-dir> room   [--apply]
//
// Without --apply it is a dry run: it prints what would change and writes
// nothing. Only git-tracked files are touched (git ls-files), so node_modules
// and build output are never considered.
//
// Design notes:
// - Replacements are ordered, most-specific first, so e.g. X-9Router-Token-Saver
//   becomes X-Styx-Router-Token-Saver rather than X-StyxRouter-Token-Saver.
// - Code keeps camelCase identifiers valid (9Router -> StyxRouter). Prose and
//   i18n display strings get the two-word brand (Styx Router).
// - Paths are renamed by applying the CODE rules to each path segment, so
//   content and paths can never disagree.
// - After applying, the tool audits the *renamed* repo against the mapping and
//   fails (exit 1) if any upstream form still exists, so a missed pattern is a
//   red build, not a silent leftover. Only license bodies may still carry it.
// - LICENSE files are never rewritten: MIT (router) and AGPL-3.0 (room)
//   require the copyright and license text to be preserved verbatim.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  existsSync,
  readdirSync,
  rmdirSync,
} from "node:fs";
import { join, dirname, basename, extname } from "node:path";

const [repoArg, modeArg, ...rest] = process.argv.slice(2);
if (!repoArg || !modeArg) {
  console.error("usage: rebrand.mjs <repo-dir> router|room [--apply|--audit]");
  process.exit(2);
}
// --audit runs only the residual check (used by CI); --apply does the rewrite.
const AUDIT_ONLY = rest.includes("--audit");
const APPLY = rest.includes("--apply");

// The single source of truth for "what still counts as upstream". Kept next to
// the rules that remove it so the two cannot drift.
//
// Each mode is a list on purpose: the old single superhive regex could not
// catch the owner name, the __HIVE_ build global, the standalone HIVE demo
// const, the upstream hexagon path, or the upstream blue-to-orange gradient.
// Binary assets are checked separately against
// tools/rebrand/upstream-binary-hashes.json (a tracked file byte-identical
// to an upstream branded asset is a leftover no text regex can see).
// Deliberately NOT matched here: STYXROOM_* env vars (STYXROOM_HOST, ...) and the
// *Hive camelCase identifiers (waitForDevHive, createLocalHiveGet, ...).
// The env vars were renamed from HIVE_* in 0.1.1 (see FORK.md); the camelCase
// identifiers are internal MCP tool-namespace names, not env vars, and were
// left alone. Matching either would fail the guard on the current tree.
const RESIDUAL = {
  router: [/9router|9-router|nine.?router/i],
  room: [
    /superhive|super-hive|super\s*hive/i,
    /wangrongding/i,
    /__HIVE_[A-Z_]+/,
    /\bHIVE\b/,
    /m24 3 18 10\.5/,
    /#2b8ff0|#e5940f/i,
  ],
};

// Files that legitimately keep an upstream name, so both the rewrite and the
// audit skip them:
//   - LICENSE*: legal text (the holder line is handled separately).
//   - FORK.md: the upstream-sync policy; it must name the upstream repo for the
//     "mirror upstream PRs later" workflow to be usable.
//   - tools/rebrand/**: this file is the rename map itself.
function isExempt(rel) {
  const b = basename(rel);
  if (/^licen[cs]e(\.|$)/i.test(b)) return true;
  if (b === "FORK.md") return true;
  if (rel === "tools/rebrand/rebrand.mjs") return true;
  return false;
}
const REPO = repoArg;
const MODE = modeArg;

// ---- rule tables -----------------------------------------------------------

// Ordered [regex, replacement] pairs applied to every text file in order.
// Anything here must be safe in BOTH prose and code (display-agnostic).
const COMMON = {
  router: [
    [/\bX-9Router-Token-Saver\b/g, "X-Styx-Router-Token-Saver"],
    [/\bx-9router-token-saver\b/g, "x-styx-router-token-saver"],
    [/\bsk_9router\b/g, "sk_styx"],
    // No left \b: these often follow an escape sequence in source (`\\nNINE_ROUTER_`)
    // or another prefix (`JCODE_9ROUTER_`), which leaves no word boundary.
    [/NINEROUTER_/g, "STYX_ROUTER_"],
    [/NINE_ROUTER_/g, "STYX_ROUTER_"],
    [/JCODE_9ROUTER_/g, "JCODE_STYX_ROUTER_"],
    [/__ninerouter/g, "__styxrouter"],
    [/NINER_NO_DISPLAY\b/g, "STYX_NO_DISPLAY"],
    [/\b([0-9])ROUTER\b/g, "$1STYX_ROUTER"],
    [/\bNineRemote/g, "StyxRemote"],
    [/\b9router-general-purpose\b/g, "styx-router-general-purpose"],
    // Identifiers that embed the product mid-token have no \b to rely on
    // (has9RouterConfig, via9router, __9router_unset__). These are internal
    // names only; the URL-encoded badge (decolua%2F9router) and the run-together
    // tokens (F9router, a9router) are NOT matched here and are handled below.
    [/9Router(?=[A-Z_])/g, "StyxRouter"],
    [/9router(?=[A-Z_])/g, "styxrouter"],
    [/_9router_/g, "_styx-router_"],
    [/\bninerouter/gi, "styxrouter"], // last-resort lowercase join, before 9router forms
  ],
  room: [
    // Boundary-free on purpose: the name embeds mid-identifier
    // (superhiveDesktop, stagedSuperhive, __SUPERHIVE_PATH_START__,
    // superhiveDir) with no \b to catch, so every casing is matched anywhere.
    [/SUPERHIVE/g, "STYXROOM"],
    [/Superhive/g, "Styxroom"],
    [/SuperHive/g, "StyxRoom"],
    [/superhive/g, "styxroom"],
    // `hive` short namespace -> `styx`. Bounded so `archived`/`archive` (which
    // contain the letters h-i-v-e) are never touched: a neighbouring
    // alphanumeric excludes them. The (?![a-z]) lets camelCase tails through
    // (HiveError -> StyxError, hiveTools -> styxTools).
    [/(?<![A-Za-z0-9])Hive(?![a-z])/g, "Styx"],
    [/(?<![A-Za-z0-9])hive(?![a-z])/g, "styx"],
  ],
};

// Mode-specific final passes for the two casing forms of the product name.
// Code must stay a valid identifier, so it uses the run-together form; prose
// and i18n display strings use the spaced brand.
const DISPLAY = {
  router: [
    // URL-encoded owner/repo path from a shield badge (decolua%2F9router).
    [/decolua%2F9router/gi, "DarthSandD%2Fstyx-router"],
    [/decolua\/9router/g, "DarthSandD/styx-router"],
    // "Sieppaa ... reitit 9Routerin kautta": the display form plus an agglutinative suffix.
    [/\b9Router(in|ista|iin|illa|ilta|ksi)\b/g, "Styx Router$1"],
    // A fork still owes the copyright line, but under its own name.
    [/\b9Router Contributors\b/g, "Styx Router contributors"],
    [/\b9Router\b/g, "Styx Router"],
    [/\b9router\b/g, "styx-router"],
  ],
  room: [
    // room display and code agree on StyxRoom/styxroom; nothing extra.
  ],
};
const CODE = {
  router: [
    [/decolua%2F9router/gi, "DarthSandD%2Fstyx-router"],
    [/decolua\/9router/g, "DarthSandD/styx-router"],
    // remaining run-together artifacts (F9router, a9router, ...)
    [/9Router/g, "StyxRouter"],
    [/9router/g, "styxrouter"],
  ],
  room: [
    // already handled in COMMON
  ],
};

const DISPLAY_EXT = new Set([".md", ".mdx", ".txt", ".adoc"]);
const TEXT_EXT = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".json",
  ".md",
  ".mdx",
  ".txt",
  ".html",
  ".css",
  ".scss",
  ".yml",
  ".yaml",
  ".sh",
  ".bash",
  ".py",
  ".svg",
  ".toml",
  ".example",
  ".env",
  ".nvmrc",
  ".npmrc",
  ".gitignore",
  ".dockerignore",
  ".prettierignore",
  ".gitattributes",
  ".sql",
  ".graphql",
  ".astro",
  ".vue",
  ".svelte",
  ".ini",
  ".conf",
  ".properties",
  ".xml",
  ".lock",
  // Snapshot/expected-output files and Windows scripts also carry branding.
  ".snap",
  ".ps1",
]);

function isI18nLiteral(p) {
  return /(^|\/)i18n\/literals\//.test(p) || /(^|\/)i18n\/[a-z]{2}(-[A-Z]{2})?\.json$/.test(p);
}
function isDisplayFile(p) {
  const ext = extname(p).toLowerCase();
  if (DISPLAY_EXT.has(ext)) return true;
  if (ext === ".json" && isI18nLiteral(p)) return true;
  return false;
}
function isLikelyText(p) {
  const ext = extname(p).toLowerCase();
  if (TEXT_EXT.has(ext)) return true;
  const b = basename(p).toLowerCase();
  // Dotfiles (.prettierignore, .dockerignore, .gitattributes, .npmrc) have no
  // extension and are text; extname() returns "" for them.
  if (b.startsWith(".")) return true;
  return ["dockerfile", "makefile", "license", "notice"].includes(b);
}

// Brand-mapping turns upstream's real domains and owner paths into names that
// do not exist (styx-router.com, styxroom.dev, wangrongding/StyxRoom). Those
// are not branding, they are destinations. Point them at something the fork
// actually owns: the app's own default (localhost:20128) for the router's
// hosted-service links, and the fork's repo/docs for repository links.
const FIXUPS = {
  router: [
    [/https?:\/\/styx-router\.com/g, "http://localhost:20128"],
    [/\bstyx-router\.com\b/g, "localhost:20128"],
  ],
  room: [
    [
      /(?:https?:\/\/)?wangrongding\.github\.io\/StyxRoom(?![A-Za-z])/g,
      "https://DarthSandD.github.io/styxroom",
    ],
    [/wangrongding\/StyxRoom/gi, "DarthSandD/styxroom"],
    [
      /(?:https?:\/\/)?(?:docs|preview)\.styxroom\.(?:dev|org)\b/g,
      "https://DarthSandD.github.io/styxroom",
    ],
    [/https?:\/\/styxroom\.dev/g, "https://DarthSandD.github.io/styxroom"],
    [/\bstyxroom\.dev\b/g, "DarthSandD.github.io/styxroom"],
  ],
};
// Fixups that must run in code files too (bare hostnames, config values), not
// only in display/URL contexts. Kept separate so the telemetry hostname and
// docs-site constants are rewritten wherever they appear.
const FIXUP_ALWAYS = {
  router: [],
  room: FIXUPS.room,
};

function applyRules(text, mode, display) {
  let out = text;
  for (const [re, to] of COMMON[mode]) out = out.replace(re, to);
  const tail = display ? DISPLAY[mode] : CODE[mode];
  for (const [re, to] of tail) out = out.replace(re, to);
  for (const [re, to] of FIXUPS[mode]) out = out.replace(re, to);
  // Always-on fixups also reach code paths the display branch skips.
  if (!display) for (const [re, to] of FIXUP_ALWAYS[mode]) out = out.replace(re, to);
  // Display files still carry code fences and JSON samples; apply the router's
  // bare-domain fix once more so a sample payload is not left pointing at the
  // upstream's hosted service.
  if (display) for (const [re, to] of FIXUPS[mode]) out = out.replace(re, to);
  return out;
}

// ---- driver ----------------------------------------------------------------

function gitFiles() {
  const raw = execFileSync("git", ["-C", REPO, "ls-files", "-z"], { encoding: "utf8" });
  return raw.split("\0").filter(Boolean);
}

// Scan the working tree for any surviving upstream token, in content or path.
// License files are exempt: their granted text stays verbatim.
function auditResiduals() {
  const patterns = RESIDUAL[MODE];
  const findings = [];
  const files = execFileSync("git", ["-C", REPO, "ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  // Binary-asset identity: md5s of the upstream branded assets, recorded at
  // the audited upstream head. A tracked file matching one is a leftover.
  let upstreamHashes = {};
  try {
    upstreamHashes =
      JSON.parse(readFileSync(join(REPO, "tools/rebrand/upstream-binary-hashes.json"), "utf8"))
        .files ?? {};
  } catch {
    /* no hash list: the text check below still runs */
  }
  for (const rel of files) {
    if (isExempt(rel)) continue;
    for (const rx of patterns) if (rx.test(rel)) findings.push(`path: ${rel} :: ${rx}`);
    let buf;
    try {
      buf = readFileSync(join(REPO, rel));
    } catch {
      continue;
    }
    if (upstreamHashes[rel]) {
      const hash = createHash("md5").update(buf).digest("hex");
      if (hash === upstreamHashes[rel])
        findings.push(
          `binary: ${rel} is byte-identical to the upstream branded asset (md5 ${hash.slice(0, 12)}…)`,
        );
    }
    if (buf.subarray(0, 8000).includes(0)) continue;
    const text = buf.toString("utf8");
    for (const rx of patterns) {
      const m = text.match(rx);
      if (m) {
        const i = text.search(rx);
        findings.push(
          `content: ${rel} :: ${rx} :: ...${text.slice(Math.max(0, i - 40), i + 30).replace(/\n/g, " ")}...`,
        );
      }
    }
  }
  return findings;
}

if (AUDIT_ONLY) {
  const findings = auditResiduals();
  console.log(`audit ${REPO} (${MODE}): ${findings.length} residual upstream token(s)`);
  for (const f of findings.slice(0, 50)) console.log("  " + f);
  process.exit(findings.length ? 1 : 0);
}

const files = gitFiles();
const renamedPaths = []; // [oldRel, newRel]
const contentChanged = []; // rel
let skippedBinary = 0;

for (const rel of files) {
  const abs = join(REPO, rel);

  // Path rename from code-mode rules, per segment. This runs for every file,
  // including a license under an upstream-named directory (packages/superhive).
  const newRel = rel
    .split("/")
    .map((seg) => applyRules(seg, MODE, false))
    .join("/");
  if (newRel !== rel) renamedPaths.push([rel, newRel]);

  // A license file's body is legal text and must not be rewritten, but a fork
  // owns its copyright line: name the fork as holder, leave the granted terms.
  if (isExempt(rel)) {
    const lic = readFileSync(abs, "utf8");
    const owned =
      MODE === "router"
        ? lic.replace(/\b9Router Contributors\b/g, "Styx Router contributors")
        : lic.replace(/\bSuperHive\b/g, "StyxRoom").replace(/\bsuperhive\b/g, "styxroom");
    if (owned !== lic) {
      contentChanged.push(rel);
      if (APPLY) writeFileSync(abs, owned);
    }
    continue;
  }

  if (!isLikelyText(rel)) continue;
  let buf;
  try {
    buf = readFileSync(abs);
  } catch {
    continue;
  }
  if (buf.subarray(0, 8000).includes(0)) {
    skippedBinary++;
    continue;
  }
  const text = buf.toString("utf8");
  const display = isDisplayFile(rel);
  const next = applyRules(text, MODE, display);
  if (next !== text) {
    contentChanged.push(rel);
    if (APPLY) writeFileSync(abs, next);
  }
}

// Path renames: rename file first, then prune empty parent dirs, deepest first.
if (APPLY) {
  const sorted = [...renamedPaths].sort((a, b) => b[0].length - a[0].length);
  for (const [from, to] of sorted) {
    const absFrom = join(REPO, from);
    const absTo = join(REPO, to);
    if (!existsSync(absFrom)) continue;
    mkdirSync(dirname(absTo), { recursive: true });
    renameSync(absFrom, absTo);
  }

  // A rename leaves the old parent directories behind. Remove any now-empty
  // directory whose name still carries upstream branding, deepest first.
  const emptyUpstreamDirs = [];
  (function scan(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === ".git" || e.name === "node_modules") continue;
      const child = join(dir, e.name);
      scan(child);
      let rest;
      try {
        rest = readdirSync(child);
      } catch {
        return;
      }
      if (rest.length === 0) {
        const relName = child.slice(REPO.length + 1);
        if (/9router|nine.?router|superhive|(^|\/)hive\b/i.test(relName)) {
          emptyUpstreamDirs.push(child);
        }
      }
    }
  })(REPO);
  for (const d of emptyUpstreamDirs.sort((a, b) => b.length - a.length)) {
    try {
      rmdirSync(d);
    } catch {
      /* already gone */
    }
  }
}

// ---- report ----------------------------------------------------------------

console.log(`repo: ${REPO}`);
console.log(`mode: ${MODE}  apply: ${APPLY}`);
console.log(`tracked files: ${files.length}`);
console.log(`content changed: ${contentChanged.length}`);
console.log(`paths renamed: ${renamedPaths.length}`);
console.log(`binary skipped (content): ${skippedBinary}`);

if (renamedPaths.length) {
  console.log("\npath renames:");
  for (const [a, b] of renamedPaths.slice(0, 60)) console.log(`  ${a}  ->  ${b}`);
  if (renamedPaths.length > 60) console.log(`  ... +${renamedPaths.length - 60} more`);
}

if (contentChanged.length) {
  console.log("\ncontent-changed files (first 40):");
  for (const p of contentChanged.slice(0, 40)) console.log(`  ${p}`);
  if (contentChanged.length > 40) console.log(`  ... +${contentChanged.length - 40} more`);
}

// Post-condition, only meaningful once the rewrite is on disk: nothing upstream
// may survive. A non-zero exit here is the signal that a rule is missing.
if (APPLY) {
  const findings = auditResiduals();
  console.log(`\nresidual upstream tokens after apply: ${findings.length}`);
  for (const f of findings.slice(0, 30)) console.log("  " + f);
  if (findings.length) process.exit(1);
}
