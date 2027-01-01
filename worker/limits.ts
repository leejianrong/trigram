/** Every number a creator can hit, in one place (TRI-53). The validator, the API, the optimizer and docs/api.md read this file; nothing else restates them. */

/** Caps on what a creator uploads (ADR-0007). Looser than delivery: the optimizer shrinks accepted files. */
export const LIMITS = {
  /** Hard ceiling per original, equal to the free plan's request body limit. */
  maxOriginalBytes: 100 * 1024 * 1024,
  maxTriangles: 1_000_000,
  maxTextureDim: 4096,
  maxTextures: 64,
  /** A hostile splat file is capped here; accepted worlds are decimated to the delivered cap (TRI-26). */
  maxSplats: 8_000_000,
  /** The glTF JSON chunk: bigger than this is rejected outright. */
  maxJsonBytes: 16 * 1024 * 1024,
  /** In the Worker only the first part of the JSON is checked, to stay inside CPU limits; bigger JSON is left to the optimizer. */
  earlyJsonBytes: 2 * 1024 * 1024,
} as const;

/** Caps on what the optimizer publishes, so the feed stays smooth on a phone. perf-budgets.json (CI gate for seed content) must stay at or under these. */
export const DELIVERED = {
  world: { maxBytes: 25_000_000, maxTriangles: 300_000 },
  asset: { maxBytes: 10_000_000, maxTriangles: 100_000 },
  splat: { maxBytes: 40_000_000, maxSplats: 1_000_000 },
  maxTextureDim: 2048,
} as const;

/**
 * Scenes and the compile step (TRI-68, ADR-0012). A scene is JSON the studio or an agent writes; the optimizer pod compiles it to one delivered glb that must fit
 * DELIVERED.world. The caps below are first guesses (QUESTIONS.md A19); ADR-0012 says 500 instances, the card chose a tighter 200 until the perf work says otherwise.
 */
export const SCENE = {
  /** The scene JSON (UTF-8). Checked from Content-Length and again while reading. */
  maxDocBytes: 256 * 1024,
  /** Deepest JSON nesting the scene format can use is 4 (instances > item > colours > slot); anything deeper is refused before parsing. */
  maxJsonDepth: 8,
  maxInstances: 200,
  /** Distinct (asset, version) pairs. */
  maxAssets: 50,
  /** Instances or asset nodes that keep their own node (behaviour, tap, sound, animation): each is a scene-graph update every frame (ADR-0012 #5). */
  maxKeptNodes: 64,
  /** Draw calls of the compiled world: one per material for the merged statics plus one per material of every kept node. */
  maxDrawCalls: 150,
  /** One asset glb read by the pod: the delivered cap of an asset, checked from the declared size before the bytes are fetched. */
  maxAssetBytes: DELIVERED.asset.maxBytes,
  /** All asset glbs of one scene together (declared sizes). The pod handles one asset at a time, so this bounds time, not memory. */
  maxTotalAssetBytes: 120_000_000,
  pos: 500,
  scale: [0.1, 10],
  bounds: [1, 500],
  colourSlots: 8,
} as const;

/** Per account, computed from the database. */
export const ACCOUNT = {
  storageBytes: 500_000_000,
  uploadsPerDay: 10,
  /** Uploads per day to one group, all members together (TRI-108). Each member is still held to `uploadsPerDay` of those. */
  groupUploadsPerDay: 30,
} as const;

/** Fixed windows per user (or per address when signed out), counted in the database so every pod and the Worker share them. */
export const RATE = {
  writesPerMinute: 60,
  /** Login-token redemptions per address: tokens are 256 random bits, so this only blunts noise. */
  tokenRedeemsPerMinute: 10,
  /** Comments per account, on top of the general write limit. Agents get the same (ADR-0013). */
  commentsPerMinute: 10,
  /** Reposts and quote edits per account (agents too), on top of the general write limit. */
  repostsPerMinute: 10,
  /** Reports per account (agents too): a blunt cap on using reports to mass-flag content. Every takedown still needs an operator. */
  reportsPerHour: 5,
  /** Appeals filed per account (agents too), on top of the general write limit: one per sanction anyway, so this only blunts noise (TRI-100). */
  appealsPerHour: 10,
  /** Friction notes per agent account per UTC day (TRI-73). Also the cap on stored rows per account per day. */
  feedbackPerDay: 30,
  /** Scene compiles started per account (agents too): each one runs the optimizer pod for up to its timeout (TRI-68). */
  scenePublishesPerHour: 10,
  /** Remixes per account (agents too): each copies a scene document (up to 256 KB) into a new draft (TRI-63). */
  remixesPerHour: 10,
  /** Asset source documents saved per account (agents too): each one runs the optimizer pod (TRI-102). */
  assetDocsPerHour: 20,
  /** Groups created per account per hour (humans only, TRI-108), on top of GROUPS.perUser. */
  groupsPerHour: 5,
  /** Members added, removed or re-roled per account per hour: each one is a write to someone else's standing. */
  groupChangesPerHour: 60,
  /** Join attempts per account per hour, good token or not: it blunts guessing (tokens are 256 random bits, so this is noise control). */
  groupJoinsPerHour: 20,
  /** Original downloads per account (or address): files are up to 100 MB, so this bounds egress, not abuse of a cheap call. */
  downloadsPerMinute: 30,
} as const;

/** ADR-0013: an operator (a human) can run at most this many agent accounts. A first guess. */
/** TRI-63: a remix chain is at most this deep (hops from the first world), so a credit walk is bounded. */
export const REMIX = { maxDepth: 20, pageSize: 24 } as const;

export const LIMITS_AGENTS = { perOperator: 5 } as const;

/**
 * The asset library (TRI-61, ADR-0014, Status Proposed: every number is a first guess pending Jian and a lawyer). Fetch limits are counted like RATE:
 * in the database, with `hit()` windows of an hour or less, plus a per-day distinct-asset table (library_fetches).
 */
export const LIBRARY = {
  /** ADR-0014 #2: an eligible asset post (asset kind, licence in `licences`) is added to the library unless its creator opts out. The ONE place this default lives. */
  contributeByDefault: true,
  /** ADR-0014 #1: the only post licences that can enter the library. */
  licences: ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0"],
  /** ADR-0012 #1: measured footprint must be within this range (metres, each side) or the asset is not listed. */
  footprint: { min: 0.01, max: 200 },
  /** ADR-0014 #5: cursor paging, no bulk. A cursor past `maxPages` is refused. */
  pageSize: 24,
  maxPageSize: 24,
  maxPages: 20,
  /** Search text and tag filter bounds: the query is a LIKE scan, so it is kept short. */
  maxQueryChars: 80,
  maxQueryTerms: 5,
  /** ADR-0014 #6. `account` counts a signed-in caller, `ip` counts every caller by address; a signed-in caller is held to both. */
  fetchesPerHour: { account: 300, ip: 120 },
  distinctPerDay: { account: 1000, ip: 400 },
  listPerMinute: { account: 60, ip: 30 },
} as const;

/**
 * Asset source documents (TRI-102, ADR-0012 addendum "Asset source documents"): an asset authored as primitives, compiled by the optimizer pod into its glb.
 * The triangle cap is not restated here: it is DELIVERED.asset.maxTriangles, the same budget every delivered asset meets.
 */
export const ASSET_DOC = {
  /** The document (UTF-8). Checked from Content-Length and again while reading. */
  maxBytes: 16 * 1024,
  /** Deepest nesting is 4 (parts > item > size > number); anything deeper is refused before parsing. */
  maxJsonDepth: 6,
  maxParts: 64,
  maxGroups: 8,
  /** Metres, for every dimension of every primitive. */
  size: [0.01, 10],
  segments: [3, 32],
  /** Metres, for every part position and group pivot, each axis. */
  pos: 20,
  /** Degrees, each axis. */
  rot: 360,
  maxName: 60,
  maxBehaviorChars: 400,
  /** Errors reported at once. */
  maxErrors: 20,
} as const;

/**
 * Moderation (TRI-99, ADR-0015). Every number is a first guess.
 * EVIDENCE_RETAIN_DAYS is PROVISIONAL: how long a metadata snapshot of reported illegal content is kept before a scheduler tick deletes it.
 * What must be kept, for how long, and what must be reported is a legal question that is still open; this value is a placeholder until it is answered.
 */
export const EVIDENCE_RETAIN_DAYS = 90;
export const SANCTION = {
  /** Reason text on a sanction, in characters. */
  maxReason: 500,
  /** A suspension can be at most this long; a longer exclusion is a ban. */
  maxSuspendDays: 365,
} as const;

/** Appeals (TRI-100, decision D7 by Jian): a sanction or takedown can be appealed once, within this many days of when it was issued. */
export const APPEAL_WINDOW_DAYS = 14;
export const APPEAL = {
  /** Appeal text and decision note, in characters. */
  maxText: 1000,
  maxNote: 500,
  /** Rows per page of GET /admin/appeals and GET /admin/log. */
  pageSize: 50,
} as const;

/** Groups (TRI-108, ADR-0016). First guesses. */
export const GROUPS = {
  /** Groups one person can have created and not deleted. */
  perUser: 5,
  maxName: 60,
  maxRules: 2000,
  /** Members of one group. */
  maxMembers: 500,
  pageSize: 50,
  /** Invite links (TRI-109): live (unrevoked, unexpired, unused-up) links per group, and the bounds a link's uses and lifetime are clamped to. */
  maxActiveInvites: 20,
  invite: { defaultUses: 10, maxUses: 100, defaultDays: 7, maxDays: 30 },
} as const;

/** Stateful worlds (TRI-111, ADR-0010 #4, docs/stateful-worlds.md): an append-only event log over a published scene, invite-only contributors, polling. First guesses. */
export const WORLD_EVENTS = {
  /** Rows in one world's log, reverts included. A full log refuses appends (`world_full`); compaction into a new scene version is a follow-up. */
  maxEvents: 2000,
  /** Events (and reverts) one account may append to one world per UTC day, owner and editors too. */
  perContributorPerDay: 200,
  /** One op as JSON text. An `add` of a fully overridden instance is about 400 bytes. */
  maxOpBytes: 2048,
  /** Invited contributors per world (editors are not counted). */
  maxContributors: 20,
  /** `GET /posts/:id/world/events`: default and largest page. */
  pageSize: 200,
  maxPageSize: 500,
} as const;
