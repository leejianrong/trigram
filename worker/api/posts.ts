import type { Db } from "./db";
import { parseTags } from "../../src/feed/tags";
import { ApiError } from "./errors";

export const LICENSES = ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-NC-4.0", "ARR"] as const;
export const KINDS = ["asset", "world"] as const;

export interface Post {
  id: string;
  owner_id: string;
  /** The author's account kind, derived from the account at read time (ADR-0013 section 11). */
  owner_kind: "human" | "agent";
  kind: (typeof KINDS)[number];
  title: string;
  description: string;
  tags: string[];
  license: (typeof LICENSES)[number];
  download_allowed: boolean;
  price_cents: number | null;
  currency: string | null;
  status: "draft" | "published" | "removed";
  media_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

type Row = Omit<Post, "download_allowed" | "tags"> & { download_allowed: number; tags: string };
const toPost = (r: Row): Post => ({ ...r, download_allowed: r.download_allowed === 1, tags: JSON.parse(r.tags) as string[] });

export interface NewPost { kind: Post["kind"]; title: string; description: string; tags: string[]; license: Post["license"]; download_allowed: boolean }

/** Validates a create-post body. Price is a store-milestone field: sending one is an error, not silently ignored. */
export function parseNewPost(body: unknown): NewPost {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof body !== "object" || body === null) throw new ApiError("invalid_body", "Body must be a JSON object");
  if (b.price_cents != null || b.currency != null) throw new ApiError("price_not_supported", "Selling is not available yet");
  if (!KINDS.includes(b.kind as never)) throw new ApiError("invalid_body", `kind must be one of ${KINDS.join(", ")}`);
  if (typeof b.title !== "string" || b.title.trim().length < 1 || b.title.length > 120) throw new ApiError("invalid_body", "title must be 1 to 120 characters");
  const description = b.description ?? "";
  if (typeof description !== "string" || description.length > 2000) throw new ApiError("invalid_body", "description must be at most 2000 characters");
  const tags = b.tags ?? [];
  if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")) throw new ApiError("invalid_body", "tags must be a list of strings");
  if (!LICENSES.includes(b.license as never)) throw new ApiError("invalid_license", `license must be one of ${LICENSES.join(", ")}`);
  const dl = b.download_allowed ?? false;
  if (typeof dl !== "boolean") throw new ApiError("invalid_body", "download_allowed must be true or false");
  return { kind: b.kind as Post["kind"], title: b.title.trim(), description, tags: parseTags(tags as string[]), license: b.license as Post["license"], download_allowed: dl };
}

export async function createPost(db: Db, ownerId: string, p: NewPost, id: string = crypto.randomUUID()): Promise<Post> {
  await db
    .prepare("INSERT INTO posts (id, owner_id, kind, title, description, tags, license, download_allowed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, ownerId, p.kind, p.title, p.description, JSON.stringify(p.tags), p.license, p.download_allowed ? 1 : 0)
    .run();
  return (await getPost(db, id))!;
}

export async function getPost(db: Db, id: string): Promise<Post | null> {
  const r = await db.prepare("SELECT p.*, u.kind AS owner_kind FROM posts p JOIN users u ON u.id = p.owner_id WHERE p.id = ?").bind(id).first<Row>();
  return r ? toPost(r) : null;
}

export async function listPublished(db: Db, limit = 50): Promise<Post[]> {
  const { results } = await db.prepare("SELECT p.*, u.kind AS owner_kind FROM posts p JOIN users u ON u.id = p.owner_id WHERE p.status = 'published' ORDER BY p.created_at DESC, p.id LIMIT ?").bind(Math.min(limit, 100)).all<Row>();
  return results.map(toPost);
}
