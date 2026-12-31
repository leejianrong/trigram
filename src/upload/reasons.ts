import type { RejectCode } from "../../worker/validate/limits";

/** What a creator reads when an upload is turned down. Plain words, what to do next, no codes. */
export const REASONS: Record<RejectCode | "network" | "unauthenticated" | "forbidden" | "invalid_body" | "blocked_url" | "unsupported_link" | "import_failed" | "size_mismatch" | "length_required" | "already_uploaded" | "quota_storage" | "quota_daily" | "rate_limited" | "captcha_required" | "captcha_failed" | "captcha_unavailable", string> = {
  unsupported_type: "We take .glb models and .ply, .spz or .splat worlds. Export your file in one of those formats.",
  file_too_large: "The file is over 100 MB. Compress textures or reduce the splat count, then try again.",
  not_a_glb: "This isn't a valid .glb file. Export again as binary glTF (.glb).",
  truncated_file: "The file looks cut off. Check that it saved fully and upload it again.",
  json_too_large: "The scene description inside the .glb is too large. Simplify the scene.",
  invalid_gltf: "We couldn't read this file. Re-export it and try again.",
  unsupported_extension: "The file uses a glTF extension we don't support. Export without Draco compression or custom extensions.",
  external_uri: "The file links to images or data outside the .glb. Embed everything in one .glb.",
  too_many_triangles: "The model has more than 1,000,000 triangles. Reduce the mesh and upload again.",
  texture_too_large: "A texture is larger than 4096 px. Resize it and upload again.",
  too_many_textures: "The model has more than 64 images. Merge textures and upload again.",
  not_a_splat: "This isn't a Gaussian splat file. Export a splat .ply, .spz or .splat.",
  unsupported_format: "Save the .ply as binary little-endian and try again.",
  too_many_splats: "The world has more than 8 million splats. Decimate it and upload again.",
  quota_storage: "You have used your 500 MB of storage. Delete something or upload a smaller file.",
  quota_daily: "You have reached 10 uploads in a day. Try again tomorrow.",
  rate_limited: "Too many requests. Wait a minute and try again.",
  captcha_required: "Complete the human check, then try again.",
  captcha_failed: "The human check failed. Try again.",
  captcha_unavailable: "Uploads are paused while we finish setup. Try again later.",
  blocked_url: "We can't fetch that address. Use a public https link to a file.",
  unsupported_link: "That link opens a web page, not a file. Use the file's download link, or export it and upload the file.",
  import_failed: "We couldn't fetch that link. Check that it is public and still valid, or upload the file instead.",
  size_mismatch: "The file didn't arrive complete. Try again.",
  length_required: "The file didn't arrive complete. Try again.",
  already_uploaded: "This file was already uploaded.",
  network: "The connection dropped. Check your network and try again.",
  unauthenticated: "Uploading opens with accounts, which are coming soon.",
  forbidden: "This post belongs to someone else.",
  invalid_body: "Check the title and file, then try again.",
};

export const reasonFor = (code: string): string => (REASONS as Record<string, string>)[code] ?? "Something went wrong. Try again.";

export const kindForFile = (name: string): "asset" | "world" => (name.toLowerCase().endsWith(".glb") ? "asset" : "world");

export const formatBytes = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
