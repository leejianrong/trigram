/** Browser side of an upload: declare the file, then PUT its bytes with progress. Sign-in headers come from the caller (TRI-13). */
export class UploadError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

type Headers = Record<string, string>;

async function readError(status: number, text: string): Promise<UploadError> {
  try {
    const e = (JSON.parse(text) as { error?: { code?: string; message?: string } }).error;
    if (e?.code) return new UploadError(e.code, e.message ?? e.code);
  } catch { /* not JSON */ }
  return new UploadError("network", `Upload failed (${status})`);
}

export async function startUpload(postId: string, file: { name: string; size: number; type: string }, headers: Headers = {}): Promise<{ mediaId: string; uploadUrl: string }> {
  const res = await fetch(`/api/v1/posts/${postId}/media`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ filename: file.name, bytes: file.size, content_type: file.type || undefined }) });
  const text = await res.text();
  if (!res.ok) throw await readError(res.status, text);
  const body = JSON.parse(text) as { media_id: string; upload_url: string };
  return { mediaId: body.media_id, uploadUrl: body.upload_url };
}

/** Asks the server to fetch a public file link for this post. */
export async function importFromLink(postId: string, url: string, headers: Headers = {}): Promise<void> {
  const res = await fetch(`/api/v1/posts/${postId}/media/import`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ url }) });
  if (!res.ok) throw await readError(res.status, await res.text());
}

/** XMLHttpRequest, because fetch cannot report upload progress. */
export function putWithProgress(url: string, file: Blob, onProgress: (sent: number, total: number) => void, headers: Headers = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded, e.total);
    xhr.onerror = () => reject(new UploadError("network", "The connection dropped; try again"));
    xhr.onload = async () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(await readError(xhr.status, xhr.responseText)));
    xhr.send(file);
  });
}

export async function uploadFile(postId: string, file: File, onProgress: (sent: number, total: number) => void, headers: Headers = {}): Promise<string> {
  const { mediaId, uploadUrl } = await startUpload(postId, file, headers);
  await putWithProgress(uploadUrl, file, onProgress, headers);
  return mediaId;
}
