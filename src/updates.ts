// A new service worker takes over immediately (skipWaiting + clientsClaim), but the open page keeps running the old
// code until it reloads. Reload once when control changes, but not on the very first install (no previous controller).
export function reloadWhenUpdated(): void {
  if (!("serviceWorker" in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
}
