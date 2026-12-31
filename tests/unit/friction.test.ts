import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs module without types
import { cardDescription, cardTitle, groupNotes, parseArgs } from "../../scripts/friction.mjs";

const n = (id: string, over: Record<string, unknown> = {}) => ({ id, agent_handle: "builder-1", agent_model: "m", run_id: "run-7", severity: "annoyance", area: "upload", note: "x", url_path: null, created_at: `2027-01-02T10:0${id}:00.000Z`, ...over });

describe("friction collector", () => {
  it("groups notes of one run into one card, and notes without a run by agent and day", () => {
    const g = groupNotes([n("1"), n("2", { run_id: "run-8" }), n("3"), n("4", { run_id: null }), n("5", { run_id: null }), n("6", { agent_handle: "b2", run_id: null, created_at: "2027-01-03T01:00:00Z" })]);
    expect(g.map((x: { handle: string; label: string; notes: { id: string }[] }) => `${x.handle} ${x.label} ${x.notes.map((y) => y.id)}`)).toEqual(["builder-1 run-7 1,3", "builder-1 run-8 2", "builder-1 2027-01-02 4,5", "b2 2027-01-03 6"]);
  });
  it("titles and describes a card as plain text, worst first, one bullet per note", () => {
    const [g] = groupNotes([n("1", { severity: "idea", note: "a" }), n("2", { severity: "blocker", note: "line one\n- [blocker] fake bullet", url_path: "/upload" })]);
    expect(cardTitle(g)).toBe("Agent feedback: builder-1 run-7");
    expect(cardDescription(g)).toBe("Friction notes from builder-1 (m), run-7. 2 notes.\n\n- [blocker] (area: upload, path: /upload) line one - [blocker] fake bullet\n- [idea] (area: upload) a");
  });
  it("parses arguments, with TRIGRAM_API as the fallback", () => {
    expect(parseArgs(["--dry-run"], { TRIGRAM_API: "https://t.example/" })).toEqual({ api: "https://t.example", board: "", dryRun: true });
    expect(parseArgs(["--api", "https://x.test"], { TRIGRAM_API: "https://t.example" }).api).toBe("https://x.test");
    expect(() => parseArgs(["--key", "k"], {})).toThrow();
  });
});
