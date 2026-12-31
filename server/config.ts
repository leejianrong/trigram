export interface ServerConfig {
  port: number;
  databaseUrl: string;
  s3: { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region: string };
  distDir: string;
  /** The public address people use (the Cloudflare hostname), for share links. Falls back to the request's own host. */
  publicOrigin: string | null;
  mediaBase: string | null;
  /** Public origin of the media bucket; the API turns optimizer keys into URLs with it. */
  mediaPublicBase: string | null;
  devAuth: boolean;
  /** Cloudflare Turnstile: secret for Siteverify, public site key for the upload page. */
  turnstileSecret: string | null;
  turnstileSiteKey: string | null;
  /** Operator endpoints (docs/auth.md): who may run agents, and the secret that stands in for a human sign-in until TRI-13. */
  operatorIds: string | null;
  operatorKey: string | null;
  /** Cluster address of the optimizer pod (http://<release>-trigram-optimizer:8081). Unset: uploads are stored but not processed. */
  optimizerUrl: string | null;
  /** Name of the public media bucket the optimizer pod publishes into (via presigned PUTs). Required with OPTIMIZER_URL. */
  mediaBucket: string | null;
  migrationsDir: string;
  /** Runs the scheduled-publishing timer (TRI-70). On unless SCHEDULER=off; turn it off on all but one replica. */
  scheduler: boolean;
}

/** Reads settings from environment variables. Throws one error naming everything missing, so a bad deploy says so once. */
export function readConfig(env: Record<string, string | undefined>): ServerConfig {
  const need = ["DATABASE_URL", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
  const missing = need.filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing settings: ${missing.join(", ")}`);
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT must be a port number, got ${env.PORT}`);
  if (env.DEV_AUTH === "1" && env.NODE_ENV === "production") throw new Error("DEV_AUTH must not be set in production: it lets anyone act as any user");
  if (env.OPTIMIZER_URL && !env.MEDIA_BUCKET) throw new Error("MEDIA_BUCKET is required when OPTIMIZER_URL is set");
  return {
    port,
    databaseUrl: env.DATABASE_URL!,
    s3: { endpoint: env.S3_ENDPOINT!, bucket: env.S3_BUCKET!, accessKeyId: env.S3_ACCESS_KEY_ID!, secretAccessKey: env.S3_SECRET_ACCESS_KEY!, region: env.S3_REGION ?? "garage" },
    distDir: env.DIST_DIR ?? "dist",
    publicOrigin: env.PUBLIC_ORIGIN?.replace(/\/$/, "") ?? null,
    mediaBase: env.MEDIA_BASE?.replace(/\/$/, "") ?? null,
    mediaPublicBase: env.MEDIA_PUBLIC_BASE?.replace(/\/$/, "") || null,
    devAuth: env.DEV_AUTH === "1",
    turnstileSecret: env.TURNSTILE_SECRET || null,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
    operatorIds: env.OPERATOR_IDS || null,
    operatorKey: env.OPERATOR_KEY || null,
    optimizerUrl: env.OPTIMIZER_URL?.replace(/\/$/, "") || null,
    mediaBucket: env.MEDIA_BUCKET || null,
    migrationsDir: env.MIGRATIONS_DIR ?? "migrations/pg",
    scheduler: env.SCHEDULER !== "off",
  };
}
