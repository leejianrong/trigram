export type UploadMode = "file" | "link";

/** /upload#link or /upload?mode=link opens the post form with the link field focused; anything else is the plain form. */
export function uploadMode(search: string, hash: string): UploadMode {
  return hash === "#link" || new URLSearchParams(search).get("mode") === "link" ? "link" : "file";
}
