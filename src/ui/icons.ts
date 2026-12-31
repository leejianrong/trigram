import { LOGO_FACES } from "./logoFaces";
/** Inline SVG icons (24 px grid, stroke style). Our own drawings; nothing copied from another app. */
const PATHS = {
  asset: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  world: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.7 2.6 4 5.6 4 9s-1.3 6.4-4 9c-2.7-2.6-4-5.6-4-9s1.3-6.4 4-9Z"/>',
  explore: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  upload: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M12 8v8M8 12h8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  file: '<path d="M6 3.5h8l4 4V20.5H6V3.5Z"/><path d="M14 3.5v4h4M12 17v-6m-2.5 2.5L12 11l2.5 2.5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  profile: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
  like: '<path d="M12 20s-7.5-4.4-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10Z"/>',
  comment: '<path d="M4 5h16v11H9l-5 4V5Z"/>',
  share: '<path d="M21 4 3 11l7 2.5L13 21l8-17ZM10 13.5 21 4"/>',
  save: '<path d="M6 3.5h12V21l-6-4.5L6 21V3.5Z"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  sound: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4v-5Z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4v-5Z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
} as const;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function icon(name: IconName, opts: { filled?: boolean; label?: string } = {}): string {
  const a11y = opts.label ? `role="img" aria-label="${opts.label}"` : 'aria-hidden="true"';
  return `<svg class="icon${opts.filled ? " filled" : ""}" viewBox="0 0 24 24" ${a11y}>${PATHS[name]}</svg>`;
}

/** The Trigram mark: a pyramid of four small pyramids around a solid core. Colours come from the --logo-* tokens; shading is baked into the geometry. */
export function logoMark(size = 28): string {
  const fill = (c: number | "core", k: number) => {
    const base = c === "core" ? "var(--logo-core)" : `var(--logo-${c + 1})`;
    if (c === "core" || k === 1) return base;
    return k < 1 ? `color-mix(in srgb, ${base} ${Math.round(k * 100)}%, black)` : `color-mix(in srgb, ${base} ${Math.round(100 / k)}%, white)`;
  };
  const polys = LOGO_FACES.map((f) => `<polygon points="${f.p}" style="fill:${fill(f.c, f.k)}"/>`).join("");
  return `<svg class="logo" width="${size}" height="${size}" viewBox="0 0 100 100" role="img" aria-label="Trigram">${polys}</svg>`;
}
