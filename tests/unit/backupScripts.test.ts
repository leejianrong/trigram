import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// The backup scripts (scripts/backup, TRI-51) run against fake rclone, pg_dump and pg_restore on PATH. No network, database or cluster.
const SCRIPTS = join(process.cwd(), "scripts/backup");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const SECRETS = { OFFSITE_ACCESS_KEY_ID: "AKIA-offsite-id-777", OFFSITE_SECRET_ACCESS_KEY: "offsite-secret-888", S3_ACCESS_KEY_ID: "GKgarageid999", S3_SECRET_ACCESS_KEY: "garage-secret-000", PGPASSWORD: "pgpass-123" };

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "backup-"));
  dirs.push(root);
  const bin = join(root, "bin"), remote = root, work = join(root, "work");
  for (const d of [bin, work, join(root, "garage/uploads"), join(root, "garage/media")]) mkdirSync(d, { recursive: true });
  // rclone maps "offsite:x" and "garage:x" onto directories and logs every call.
  const fake = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  fake("rclone", `
echo "rclone $*" >> "$FAKE/log"
p() { case "$1" in offsite:*) echo "$FAKE/offsite/\${1#offsite:}";; garage:*) echo "$FAKE/garage/\${1#garage:}";; *) echo "$1";; esac; }
cmd=$1; shift
case "$cmd" in
  copyto) mkdir -p "$(dirname "$(p "$2")")"; cp "$(p "$1")" "$(p "$2")";;
  lsf) ls "$(p "$1")" 2>/dev/null || true;;
  deletefile) rm "$(p "$1")";;
  copy) mkdir -p "$(p "$2")"; cp -r "$(p "$1")/." "$(p "$2")/";;
  *) echo "unexpected rclone $cmd" >&2; exit 9;;
esac`);
  fake("pg_dump", `echo "pg_dump $*" >> "$FAKE/log"; [ -z "\${FAKE_DUMP_FAIL:-}" ] || exit 1; while [ $# -gt 0 ]; do [ "$1" = -f ] && out=$2; shift; done; echo PGDMP-fake > "$out"`);
  fake("pg_restore", `echo "pg_restore $*" >> "$FAKE/log"; case "$1" in --list) grep -q PGDMP "$2";; esac`);
  const env = { PATH: `${bin}:/usr/bin:/bin`, FAKE: root, BACKUP_DIR: work, ...SECRETS, OFFSITE_ENDPOINT: "https://s3.offsite.example", OFFSITE_BUCKET: "bk", GARAGE_ENDPOINT: "http://garage:3900" };
  const run = (script: string, args: string[] = [], extra: Record<string, string> = {}) =>
    spawnSync("sh", [join(SCRIPTS, script), ...args], { env: { ...env, ...extra }, encoding: "utf8" });
  const log = () => (existsSync(join(root, "log")) ? readFileSync(join(root, "log"), "utf8") : "");
  return { root, work, remote, run, log, offsite: (p: string) => join(root, "offsite", p) };
}
const name = (day: number) => `trigram-202601${String(day).padStart(2, "0")}T030000Z.dump`;
const noSecrets = (s: string) => { for (const v of Object.values(SECRETS)) expect(s).not.toContain(v); };

describe("prune_keep", () => {
  const prune = (keep: string, input: string) =>
    spawnSync("sh", ["-c", `. ${SCRIPTS}/lib.sh; printf '%s' "$1" | prune_keep ${keep}`, "sh", input], { encoding: "utf8" });

  it("lists everything but the newest N, oldest first", () => {
    const r = prune("2", [name(3), name(1), name(5), name(2), name(4)].join("\n"));
    expect(r.stdout.trim().split("\n")).toEqual([name(1), name(2), name(3)]);
  });
  it("prints nothing when there are not more than N", () => {
    expect(prune("3", [name(1), name(2), name(3)].join("\n")).stdout).toBe("");
  });
  it("never lists a file that is not shaped like a dump", () => {
    const r = prune("1", [name(1), name(2), "notes.txt", "trigram-latest.dump", "garage/"].join("\n"));
    expect(r.stdout.trim()).toBe(name(1));
  });
  it("rejects a bad retention", () => {
    for (const bad of ["0", "x", "''", "-1"]) expect(prune(bad, name(1)).status).not.toBe(0);
  });
});

describe("dump.sh", () => {
  it("writes a verified dump with no partial file left", () => {
    const s = sandbox();
    const r = s.run("dump.sh");
    expect(r.status).toBe(0);
    const files = readdirSync(s.work);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^trigram-\d{8}T\d{6}Z\.dump$/);
    expect(s.log()).toContain("pg_dump -Fc");
    expect(s.log()).toContain("pg_restore --list");
    noSecrets(r.stdout + r.stderr);
  });
  it("fails, leaving nothing to ship, when pg_dump fails", () => {
    const s = sandbox();
    const r = s.run("dump.sh", [], { FAKE_DUMP_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(readdirSync(s.work).filter((f) => f.endsWith(".dump"))).toEqual([]);
  });
});

describe("ship.sh", () => {
  it("uploads the dump, prunes to the retention and copies both buckets, without echoing secrets", () => {
    const s = sandbox();
    mkdirSync(s.offsite("bk/trigram/postgres"), { recursive: true });
    for (const d of [1, 2, 3]) writeFileSync(s.offsite(`bk/trigram/postgres/${name(d)}`), "old");
    writeFileSync(s.offsite("bk/trigram/postgres/keep-me.txt"), "x");
    writeFileSync(join(s.work, name(9)), "PGDMP-new");
    writeFileSync(join(s.remote, "garage/uploads/a.bin"), "A");
    writeFileSync(join(s.remote, "garage/media/b.bin"), "B");
    const r = s.run("ship.sh", [], { BACKUP_RETENTION: "2", BACKUP_BUCKETS: "uploads,media" });
    expect(r.status).toBe(0);
    expect(readdirSync(s.offsite("bk/trigram/postgres")).sort()).toEqual([name(3), name(9), "keep-me.txt"].sort());
    expect(readFileSync(s.offsite("bk/trigram/garage/uploads/a.bin"), "utf8")).toBe("A");
    expect(readFileSync(s.offsite("bk/trigram/garage/media/b.bin"), "utf8")).toBe("B");
    expect(s.log()).not.toMatch(/rclone sync/); // copies only: an emptied bucket must not empty the backup
    noSecrets(r.stdout + r.stderr + s.log());
  });
  it("fails and prunes nothing when there is no dump", () => {
    const s = sandbox();
    mkdirSync(s.offsite("bk/trigram/postgres"), { recursive: true });
    writeFileSync(s.offsite(`bk/trigram/postgres/${name(1)}`), "old");
    expect(s.run("ship.sh").status).not.toBe(0);
    expect(readdirSync(s.offsite("bk/trigram/postgres"))).toEqual([name(1)]);
  });
  it("refuses to start without an off-site target or credentials", () => {
    const s = sandbox();
    writeFileSync(join(s.work, name(9)), "PGDMP-new");
    for (const k of ["OFFSITE_BUCKET", "OFFSITE_ENDPOINT", "OFFSITE_ACCESS_KEY_ID", "OFFSITE_SECRET_ACCESS_KEY"]) {
      const r = s.run("ship.sh", [], { [k]: "" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(k);
    }
  });
});

describe("restore.sh", () => {
  const env = { RESTORE_DATABASE_URL: "postgres://trigram:hunter2@new-pg:5432/scratch" };

  it("--dry-run prints the plan, changes nothing and hides the password", () => {
    const s = sandbox();
    const r = s.run("restore.sh", ["--dry-run"], env);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("restore plan");
    expect(r.stdout).toContain("scratch");
    expect(r.stdout).toContain("bucket uploads");
    expect(r.stdout).toContain("bucket media");
    expect(r.stdout).toContain("dry run");
    expect(r.stdout).not.toContain("hunter2");
    expect(s.log()).toBe("");
  });
  it("restores the newest dump into the target and copies the buckets back", () => {
    const s = sandbox();
    mkdirSync(s.offsite("bk/trigram/postgres"), { recursive: true });
    writeFileSync(s.offsite(`bk/trigram/postgres/${name(1)}`), "PGDMP-old");
    writeFileSync(s.offsite(`bk/trigram/postgres/${name(2)}`), "PGDMP-new");
    mkdirSync(s.offsite("bk/trigram/garage/uploads"), { recursive: true });
    writeFileSync(s.offsite("bk/trigram/garage/uploads/a.bin"), "A");
    mkdirSync(s.offsite("bk/trigram/garage/media"), { recursive: true });
    const r = s.run("restore.sh", [], { ...env, TMPDIR: s.work });
    expect(r.status).toBe(0);
    expect(s.log()).toMatch(new RegExp(`pg_restore --clean --if-exists --no-owner --dbname ${env.RESTORE_DATABASE_URL.replace(/[/]/g, "\\/")} .*${name(2)}`));
    expect(s.log()).not.toContain(name(1));
    expect(readFileSync(join(s.remote, "garage/uploads/a.bin"), "utf8")).toBe("A");
    noSecrets(r.stdout + r.stderr);
    expect(r.stdout + r.stderr).not.toContain("hunter2");
  });
  it("--db-only skips buckets and --buckets-only skips the database", () => {
    const s = sandbox();
    expect(s.run("restore.sh", ["--db-only", "--dry-run"], env).stdout).not.toContain("bucket uploads");
    const b = s.run("restore.sh", ["--buckets-only", "--dry-run"]);
    expect(b.status).toBe(0);
    expect(b.stdout).not.toContain("pg_restore");
  });
  it("needs a target database and rejects odd arguments", () => {
    const s = sandbox();
    expect(s.run("restore.sh", ["--dry-run"]).status).not.toBe(0);
    expect(s.run("restore.sh", ["--dry-run", "--dump", "../x"], env).status).not.toBe(0);
    expect(s.run("restore.sh", ["--nope"], env).status).not.toBe(0);
  });
  it("fails on an off-site target holding no dump", () => {
    const s = sandbox();
    expect(s.run("restore.sh", ["--db-only"], env).status).not.toBe(0);
    expect(s.log()).not.toContain("pg_restore --clean");
  });
});

describe("scripts", () => {
  it("are strict shell", () => {
    for (const f of ["dump.sh", "ship.sh", "restore.sh"]) expect(readFileSync(join(SCRIPTS, f), "utf8")).toMatch(/^set -eu$/m);
  });
});
