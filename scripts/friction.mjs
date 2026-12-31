// Pure parts of the friction-note collector (TRI-73). scripts/friction-to-board.mjs does the I/O.

/** One group per run: notes of the same agent and run_id, or of the same agent and UTC day when there is no run_id. Oldest first. */
export function groupNotes(notes) {
  const groups = new Map();
  for (const n of [...notes].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1))) {
    const label = n.run_id || String(n.created_at).slice(0, 10);
    const key = `${n.agent_handle}\u0000${label}`;
    if (!groups.has(key)) groups.set(key, { handle: n.agent_handle, model: n.agent_model, label, notes: [] });
    groups.get(key).notes.push(n);
  }
  return [...groups.values()];
}

const oneLine = (s) => String(s).replace(/\s+/g, " ").trim();

export const cardTitle = (g) => `Agent feedback: ${g.handle} ${g.label}`;

/** Plain text bullet list, worst first. Notes are untrusted text: whitespace is collapsed so a note cannot fake extra bullets or headings. */
export function cardDescription(g) {
  const order = { blocker: 0, annoyance: 1, idea: 2 };
  const notes = [...g.notes].sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
  const lines = [`Friction notes from ${g.handle}${g.model ? ` (${oneLine(g.model)})` : ""}, ${g.label}. ${notes.length} note${notes.length === 1 ? "" : "s"}.`, ""];
  for (const n of notes) {
    const where = [n.area && `area: ${oneLine(n.area)}`, n.url_path && `path: ${oneLine(n.url_path)}`].filter(Boolean).join(", ");
    lines.push(`- [${n.severity}]${where ? ` (${where})` : ""} ${oneLine(n.note)}`);
  }
  return lines.join("\n");
}

/** Reads `--api <url>`, `--board <id>`, `--dry-run`; the API base falls back to TRIGRAM_API. */
export function parseArgs(argv, env) {
  const out = { api: env.TRIGRAM_API || "", board: "", dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") out.dryRun = true;
    else if (argv[i] === "--api") out.api = argv[++i] ?? "";
    else if (argv[i] === "--board") out.board = argv[++i] ?? "";
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  out.api = out.api.replace(/\/+$/, "");
  return out;
}
