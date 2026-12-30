/** First-run setup of a single-node Garage through its admin API (v1): layout, the app's S3 key, and the buckets. Safe to run again at every install and upgrade. */
export interface BootstrapConfig {
  adminUrl: string;
  adminToken: string;
  accessKeyId: string;
  secretAccessKey: string;
  zone: string;
  capacityBytes: number;
  /** Private buckets the app reads and writes (uploads). */
  buckets: string[];
  /** Buckets served as a public website (the seed media). The app key may write to them too. */
  publicBuckets: string[];
}

type Doer = typeof fetch;
type Reply = { status: number; json: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any -- Garage's JSON, read field by field below

export async function bootstrapGarage(cfg: BootstrapConfig, doFetch: Doer = fetch, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), log: (m: string) => void = console.log): Promise<void> {
  const call = async (method: string, path: string, body?: unknown): Promise<Reply> => {
    const res = await doFetch(`${cfg.adminUrl.replace(/\/$/, "")}${path}`, { method, headers: { authorization: `Bearer ${cfg.adminToken}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const ok = (what: string, r: Reply) => {
    if (r.status >= 300) throw new Error(`Garage ${what} failed: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
    return r.json;
  };

  let status: Reply["json"] | null = null;
  for (let i = 0; i < 60 && !status; i++) {
    try {
      const r = await call("GET", "/v1/status");
      if (r.status === 200) status = r.json;
    } catch {
      /* not up yet */
    }
    if (!status) await sleep(2000);
  }
  if (!status) throw new Error("Garage did not become ready");

  // Layout: one node, one zone. Applying needs the next version number.
  const layout = ok("layout", await call("GET", "/v1/layout"));
  if (!layout.roles.some((r: { id: string }) => r.id === status.node)) {
    ok("stage layout", await call("POST", "/v1/layout", [{ id: status.node, zone: cfg.zone, capacity: cfg.capacityBytes, tags: [] }]));
    ok("apply layout", await call("POST", "/v1/layout/apply", { version: layout.version + 1 }));
    log("layout applied");
  }

  // The app's key is chosen by us (stored in the chart's Secret), not generated here, so a reinstall keeps working.
  const key = await call("GET", `/v1/key?id=${encodeURIComponent(cfg.accessKeyId)}`);
  if (key.status !== 200) {
    ok("import key", await call("POST", "/v1/key/import", { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, name: "trigram-app" }));
    log("app key imported");
  }

  for (const [name, isPublic] of [...cfg.buckets.map((b) => [b, false] as const), ...cfg.publicBuckets.map((b) => [b, true] as const)]) {
    let bucket = await call("GET", `/v1/bucket?globalAlias=${encodeURIComponent(name)}`);
    if (bucket.status === 404) {
      bucket = await call("POST", "/v1/bucket", { globalAlias: name });
      log(`bucket ${name} created`);
    }
    const info = ok(`bucket ${name}`, bucket);
    ok(`allow ${name}`, await call("POST", "/v1/bucket/allow", { bucketId: info.id, accessKeyId: cfg.accessKeyId, permissions: { read: true, write: true, owner: false } }));
    if (isPublic && !info.websiteAccess) ok(`website ${name}`, await call("PUT", `/v1/bucket?id=${info.id}`, { websiteAccess: { enabled: true, indexDocument: "index.html" } }));
  }
  log("garage ready");
}

export function readBootstrapConfig(env: Record<string, string | undefined>): BootstrapConfig {
  const need = ["GARAGE_ADMIN_URL", "GARAGE_ADMIN_TOKEN", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].filter((k) => !env[k]);
  if (need.length) throw new Error(`Missing settings: ${need.join(", ")}`);
  if (!/^GK[0-9a-f]{24}$/.test(env.S3_ACCESS_KEY_ID!)) throw new Error("S3_ACCESS_KEY_ID must be GK followed by 24 hex digits (Garage's key format)");
  if (!/^[0-9a-f]{64}$/.test(env.S3_SECRET_ACCESS_KEY!)) throw new Error("S3_SECRET_ACCESS_KEY must be 64 hex digits (Garage's key format)");
  const list = (v: string | undefined, d: string) => (v ?? d).split(",").map((s) => s.trim()).filter(Boolean);
  return {
    adminUrl: env.GARAGE_ADMIN_URL!, adminToken: env.GARAGE_ADMIN_TOKEN!, accessKeyId: env.S3_ACCESS_KEY_ID!, secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
    zone: env.GARAGE_ZONE ?? "home", capacityBytes: Number(env.GARAGE_CAPACITY_BYTES ?? 100 * 1024 ** 3),
    buckets: list(env.GARAGE_BUCKETS, "uploads"), publicBuckets: list(env.GARAGE_PUBLIC_BUCKETS, "media"),
  };
}
