#!/usr/bin/env node
// Release-notes draft (TRI-116, docs/releasing.md): merged PR titles grouped by card, new migrations, new environment variables.
//   node scripts/changelog-draft.mjs <from-tag|-> <to-ref>     ("-" = from the first commit)
// The lead reviews the draft and pastes it into CHANGELOG.md. Formatting is pure and unit-tested; the git calls are thin.
import { execFileSync } from "node:child_process";

/** Squash-merge subjects: "Title (TRI-12, 7a) (#34)". */
export function parseSubjects(subjects) {
  return subjects.map((s) => {
    const m = s.match(/^(.*?)\s*\(#(\d+)\)\s*$/);
    const title = m ? m[1] : s.trim();
    return { title, pr: m ? Number(m[2]) : null, card: title.match(/\bTRI-\d+\b/)?.[0] ?? null };
  });
}

/** `git diff --name-status` lines -> added D1 and Postgres migrations, plus edited ones (edits to shipped migrations are a red flag). */
export function diffMigrations(lines) {
  const out = { d1: [], pg: [], modified: [] };
  for (const line of lines) {
    const [status, path] = line.split("\t");
    const pg = /^migrations\/pg\/[^/]+\.sql$/.test(path ?? "");
    const d1 = /^migrations\/[^/]+\.sql$/.test(path ?? "");
    if (!pg && !d1) continue;
    if (status === "A") out[pg ? "pg" : "d1"].push(path);
    else if (status === "M") out.modified.push(path);
  }
  for (const k of Object.keys(out)) out[k].sort();
  return out;
}

/** Environment names read in added lines of a unified diff. Names that look like credentials are flagged. */
export function newEnvVars(diff) {
  const seen = new Map();
  for (const line of diff.split("\n")) {
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    for (const m of line.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)) seen.set(m[1], /SECRET|KEY|TOKEN|PASSWORD|DATABASE_URL/.test(m[1]));
  }
  return [...seen].map(([name, secret]) => ({ name, secret }));
}

const cardNo = (c) => Number(c.slice(4));

export function formatDraft({ from, to, prs, migrations, env }) {
  const pr = (p) => (p.pr ? ` (#${p.pr})` : "");
  const cards = prs.filter((p) => p.card).sort((a, b) => cardNo(a.card) - cardNo(b.card) || (a.pr ?? 0) - (b.pr ?? 0));
  const other = prs.filter((p) => !p.card);
  const strip = (p) => p.title.replace(/\s*\(TRI-\d+[^)]*\)/, "").replace(/^TRI-\d+:\s*/, "").trim();
  const lines = [`## ${to}`, "", `Changes since ${from}.`, "", "### Changes"];
  lines.push(...(cards.length ? cards.map((p) => `- ${p.card}: ${strip(p)}${pr(p)}`) : ["- None."]));
  if (other.length) lines.push("", "### Other changes", ...other.map((p) => `- ${p.title}${pr(p)}`));
  lines.push("", "### Migrations");
  const all = [...migrations.d1, ...migrations.pg];
  if (!all.length && !migrations.modified.length) lines.push("No database migrations.");
  else {
    lines.push(...all.map((f) => `- ${f}`));
    if (migrations.modified.length) lines.push("", "Edited existing migrations (check they are safe):", ...migrations.modified.map((f) => `- ${f}`));
    lines.push("", "Each migration must be backward compatible with the previous release (docs/releasing.md).");
  }
  lines.push("", "### New environment variables");
  if (!env.length) lines.push("No new environment variables.");
  else lines.push(...env.map((e) => `- \`${e.name}\`${e.secret ? " (secret)" : ""}`));
  return lines.join("\n") + "\n";
}

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 64 << 20 });

function main([from, to]) {
  if (!from || !to) throw new Error("usage: changelog-draft.mjs <from-tag|-> <to-ref>");
  const base = from === "-" ? git("rev-list", "--max-parents=0", to).trim().split("\n")[0] : from;
  const subjects = git("log", "--format=%s", "--first-parent", `${from === "-" ? "" : base + ".."}${to}`).split("\n").filter(Boolean);
  const migrations = diffMigrations(git("diff", "--name-status", base, to, "--", "migrations").split("\n").filter(Boolean));
  const env = newEnvVars(git("diff", base, to, "--", "server/config.ts", "optimizer"));
  process.stdout.write(formatDraft({ from: from === "-" ? "the start" : from, to, prs: parseSubjects(subjects), migrations, env }));
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
