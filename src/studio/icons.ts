// Dock icons, same 24 px stroke style as src/ui/icons.ts. Kept here so the first-load bundle does not carry them.
const P = {
  add: '<path d="M12 5v14M5 12h14"/>',
  camera: '<path d="M12 4a8 8 0 1 0 8 8"/><path d="m16 3.5 4 .5-.5 4"/><circle cx="12" cy="12" r="2"/>',
  object: '<path d="M12 3v18M3 12h18M12 3l-2.5 2.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5"/>',
  undo: '<path d="M9 7 4.5 11.5 9 16"/><path d="M5 11.5h8a6 6 0 0 1 6 6"/>',
  redo: '<path d="m15 7 4.5 4.5L15 16"/><path d="M19 11.5h-8a6 6 0 0 0-6 6"/>',
  snap: '<path d="M4 4h16v16H4zM4 12h16M12 4v16"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.5 11v5M13.5 11v5"/>',
  menu: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  rotl: '<path d="M5 12a7 7 0 1 0 2.2-5.1"/><path d="M4.5 4v4h4"/>',
  rotr: '<path d="M19 12a7 7 0 1 1-2.2-5.1"/><path d="M19.5 4v4h-4"/>',
  minus: '<path d="M5 12h14"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  mirror: '<path d="M12 3v18"/><path d="M8.5 7 3.5 12l5 5z"/><path d="m15.5 7 5 5-5 5z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
} as const;
export type StudioIcon = keyof typeof P;
export const ico = (n: StudioIcon): string => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`;
