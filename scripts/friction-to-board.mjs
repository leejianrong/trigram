#!/usr/bin/env node
// Turns uncollected agent friction notes (TRI-73) into Pandan cards labelled agent-feedback, one card per run.
// Usage: OPERATOR_KEY=... node scripts/friction-to-board.mjs --api https://host [--board <id>] [--dry-run]
// The key comes from the environment only and is never printed. Needs the `pandan` CLI; the board defaults to the one pinned here (`pandan board use TRI`).
import { execFileSync } from "node:child_process";
import { cardDescription, cardTitle, groupNotes, parseArgs } from "./friction.mjs";

const LABEL = "agent-feedback";
const args = parseArgs(process.argv.slice(2), process.env);
const key = process.env.OPERATOR_KEY;
if (!args.api || !key) {
  console.error("Set OPERATOR_KEY in the environment and pass --api <url> (or set TRIGRAM_API).");
  process.exit(2);
}

async function api(path, init = {}) {
  const res = await fetch(`${args.api}/api/v1${path}`, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" } });
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} failed: ${res.status}`); // never echo headers or bodies that could carry the key
  return res.json();
}

const pandan = (...a) => JSON.parse(execFileSync("pandan", [...a, "--json", ...(args.board ? ["--board", args.board] : [])], { encoding: "utf8" }));

function labelId() {
  const find = (r) => r.labels.find((l) => l.name === LABEL)?.id;
  const have = find(pandan("label", "list"));
  if (have !== undefined) return String(have);
  pandan("label", "create", LABEL);
  return String(find(pandan("label", "list")));
}

const { feedback } = await api("/admin/feedback?collected=false&limit=200");
const groups = groupNotes(feedback);
if (!groups.length) {
  console.log("No uncollected friction notes.");
  process.exit(0);
}
if (args.dryRun) {
  for (const g of groups) console.log(`${cardTitle(g)}\n${cardDescription(g)}\n`);
  console.log(`Dry run: ${groups.length} card(s) would be created from ${feedback.length} note(s). Nothing was changed.`);
  process.exit(0);
}
const label = labelId();
for (const g of groups) {
  const made = pandan("create", cardTitle(g), "--description", cardDescription(g), "--label", label);
  const card = made.card ?? made;
  const ref = String(card.ref ?? card.key ?? card.id);
  for (const n of g.notes) await api(`/admin/feedback/${n.id}/collected`, { method: "POST", body: JSON.stringify({ card_id: ref }) });
  console.log(`${ref}: ${cardTitle(g)} (${g.notes.length})`);
}
