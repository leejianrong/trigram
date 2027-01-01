/** TRI-105 (42a): WebXR is behind `?xr=1` until 42c. Temporary. */
export const xrFlag = (search: string): boolean => new URLSearchParams(search).get("xr") === "1";

interface XrNav { xr?: { isSessionSupported?: (mode: string) => Promise<boolean> } }

/** True when the browser can run an immersive-vr session. False on any error, or when the answer takes longer than `timeoutMs`. */
export async function detectXr(nav: XrNav = navigator as XrNav, timeoutMs = 1500): Promise<boolean> {
  try {
    const ask = nav.xr?.isSessionSupported?.("immersive-vr");
    if (!ask) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((r) => { timer = setTimeout(() => r(false), timeoutMs); });
    return (await Promise.race([ask.then((v) => v === true), late]).finally(() => clearTimeout(timer)));
  } catch {
    return false;
  }
}
