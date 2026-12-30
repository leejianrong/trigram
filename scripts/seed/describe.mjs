// Writes `description` and `tags` into seed/manifest.json for every post. Run after build.mjs (which rewrites entries it rebuilds): node scripts/seed/describe.mjs
// Worlds are written by hand below. Assets match the first rule whose pattern hits the id; the rule gives a noun phrase and tags.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const manifestPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../seed/manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

const WORLDS = {
  "asteroid-garden": ["A garden of floating rocks and glowing plants drifting in open space. Fly between them.", "space garden floating sci-fi calm"],
  "coral-reef": ["A reef of branching coral, anemones and shells on the seabed.", "underwater reef ocean coral nature"],
  "desert-ruins": ["Broken columns and arches half buried in sand, lit by low golden sun.", "desert ruins sunset ancient"],
  "winter-cabin": ["A wooden cabin in a snowy clearing ringed by pines.", "winter snow cabin cozy forest"],
  island: ["A small village on an island that floats above the clouds.", "island village floating fantasy"],
  "lofi-room": ["A cozy room at night: desk lamp, records and rain on the window.", "lofi room night cozy interior"],
  mountain: ["A splat scan of a mountain, best seen from far away.", "mountain landscape scan splat nature"],
  workshop: ["A cluttered workshop with benches, tools and half-finished projects.", "workshop tools interior scan"],
  "lantern-lounge": ["A dim lounge lit by paper lanterns.", "lounge lantern interior cozy"],
  harbour: ["A corner of a harbour with boats, ropes and wet stone.", "harbour boats waterfront scene"],
  "back-alley": ["A narrow back alley with pipes, bins and fire escapes.", "alley city urban scene"],
  tree: ["A single tree captured as a Gaussian splat.", "tree nature scan splat"],
  pizza: ["A whole pizza captured as a Gaussian splat. Orbit it.", "pizza food scan splat"],
  "plant-scan": ["A houseplant in its pot, scanned as a Gaussian splat.", "plant houseplant scan splat"],
  street: ["A street intersection with a parked car, decimated to the 1M splat cap. Z-up scan.", "street city intersection scan splat"],
};

// [id pattern, what it is, tags]
const RULES = [
  [/potion|brew|flask|vial|erlenmeyer/, "potion bottle", "potion bottle fantasy glass"],
  [/succulent|cactus|jade|snake-plant/, "potted succulent", "plant succulent houseplant"],
  [/food-|croissant|carrot-cake|cheesebox|lemon|pizza/, "food model", "food kitchen"],
  [/ship|dutch/, "sailing ship", "ship boat sea nautical"],
  [/retro|crt|television|cassette|boombox|payphone|rotary/, "retro electronics piece", "retro vintage electronics"],
  [/camera/, "camera", "camera gadget"],
  [/sofa|armchair|arm-chair|lounge-chair|ottoman|chair|stool|rockingchair/, "seat", "furniture seating chair"],
  [/table|desk/, "table", "furniture table"],
  [/cabinet|commode|drawer|nightstand|shelf|shelves|bookshelf|console/, "storage piece", "furniture storage"],
  [/bed|pillow/, "bedroom piece", "furniture bedroom soft"],
  [/lamp|lantern|chandelier|lightbulb|diya/, "light", "lamp lighting"],
  [/vase|bottle|pot|jug|bowl|goblet|tea-set|candleholder|bucket|basket/, "vessel", "ceramic vessel homeware"],
  [/book|frame|mirror|chalkboard|clock|watch|dartboard/, "wall or shelf piece", "decor interior"],
  [/barrel|crate|box|chest|trash-can|bucket/, "container", "container storage prop"],
  [/plant|fern|shrub|flower|tree|root|branches|stump|trunk|nettle|dandelion|anthurium|calathea|pachira|periwinkle|quiver|empodium|gazania|weed/, "plant", "plant nature botanical"],
  [/rock|boulder|stone|pit|moss/, "rock", "rock stone nature"],
  [/statue|bust|elephant|duck|gnome|cat|lion|horse|rat|toy/, "figure", "statue figure sculpture"],
  [/street|road|fence|barrier|fire-escape|pier|pipes|airduct|aircon|utility|power-box|fort|castle|window|sign|hose|extinguisher|cannon/, "set-dressing piece", "modular urban prop environment"],
  [/ukulele|chess|baseball|football|katana|drill|hammer|megaphone|wheelchair|tyre|cash|coffee-cart|covered-car|tool|watering|cans|office|food-cans|picnic|brass/, "everyday object", "object prop"],
];

const WORDS = /[a-z0-9]+/g;
for (const e of manifest) {
  const title = e.title.replace(/_/g, " ").replace(/\s+\d+$/, "").trim();
  let description, tags;
  if (e.id === "trigram-pyramid") { description = "The Trigram logo as a 16-triangle pyramid. The smallest post in the feed."; tags = "trigram logo lowpoly pyramid"; }
  else if (WORLDS[e.id]) [description, tags] = WORLDS[e.id];
  else {
    const [, what, t] = RULES.find(([re]) => re.test(e.id)) ?? [0, "model", "prop"];
    description = `${title}: a ${what} to orbit and inspect up close.`;
    tags = `${t} ${(title.toLowerCase().match(WORDS) ?? []).filter((w) => w.length > 3).slice(0, 2).join(" ")}`;
  }
  const all = [...new Set([...tags.split(" ").filter(Boolean), e.kind, e.license.startsWith("CC0") ? "cc0" : "ccby", ...(e.source?.includes("polyhaven") ? ["polyhaven"] : [])])];
  e.description = description;
  e.tags = all.slice(0, 10);
}
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`described ${manifest.length} posts`);
