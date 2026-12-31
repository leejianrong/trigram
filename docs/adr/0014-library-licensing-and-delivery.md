# ADR-0014: Library licensing, contribution default and delivery protection

- Status: Proposed, needs Jian's review and a lawyer's look at the terms clause
- Date: 2026-12-31
- Deciders: Jian (to confirm), Claude

## Context
The asset library (TRI-61) is where assets published on Trigram become parts that worlds are built from (ADR-0012). Product decision of 2026-12-31: the library licence is CC-BY by default, with opt-out. Creators should also be able to see that their work is not made easy to copy in bulk.

ADR-0004 gave every post a licence (CC0, CC-BY, CC-BY-NC, CC-BY-SA or all rights reserved) and a `download_allowed` flag, and said plainly that viewer streaming exposes the optimised file, so "no download" is a courtesy and not DRM. This ADR builds on that and does not change it. The API today accepts `CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`, `CC-BY-NC-4.0` and `ARR` (`docs/api.md`).

## Decisions

### 1. Licences that can enter the library
Only three: `CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`. These are the ids ADR-0012 calls "a fixed list". The reason is simple: a world compiles many assets into one glb (ADR-0012 #5), and that only works if anyone who builds a world may use any listed asset. NC and all-rights-reserved assets cannot be mixed into a world that someone else publishes, so they stay out.

How this relates to existing posts: the post licence list in ADR-0004 stays as it is. A post with `CC-BY-NC-4.0` or `ARR` is a normal post in the feed. It is not in the library, it cannot be placed in a scene, and it cannot be remixed (ADR-0012 #6 already refuses remix when the licence forbids it). Nothing is deleted or migrated. If the author later changes the licence to one of the three, the new version enters the library. A licence change applies to new versions only (ADR-0012 #4), so what was published under one licence stays under it.

CC-BY-SA caveat: a world that contains a CC-BY-SA asset may need to be shared alike. The compile step already lists every distinct licence in its report. Whether the compiled world must itself be CC-BY-SA is a legal question (below); until answered, the studio shows a warning when a scene contains a SA asset and the world's licence defaults to CC-BY-SA in that case.

### 2. Contribution default
Publishing an asset (not a world) with a post licence of CC0 or CC-BY, or leaving the licence unchosen, adds it to the library under `CC-BY-4.0` by default. The licence picker on the publish page shows the default selected and states, above the Publish button, "Others can use this in their worlds. They must credit you." The creator can opt out in one tap: picking a different licence or untoggling "Add to library" keeps the post out. The choice is per asset, and can be changed for later versions.

Worlds are not contributed to the library as assets. A world is a post with its own licence; whether others may remix it is the remix rule in ADR-0012.

### 3. Terms clause
This is draft text for the contributor, and for a lawyer to rewrite. It is shown at first publish and kept linked from the publish page.

> When you add an asset to the library, you license it to everyone under the Creative Commons licence you picked, which is CC BY 4.0 unless you changed it. That means anyone can use it, change it and put it in their own worlds, including for money, as long as they credit you. The licence cannot be taken back for copies already made. You can stop adding new versions at any time, and you can ask us to remove an asset; we will stop showing and serving it and worlds built from it will be rebuilt without it, but copies people have already downloaded or built into worlds they saved stay under the licence they got.
>
> Only add things you made or have the right to license this way. Do not add other people's work, work you copied from elsewhere, or things with a licence that does not allow it. If you do, we will remove it, and you are responsible for it.
>
> We show your name and the credit line you gave next to the asset and in the credits of every world built with it. We do not promise that nobody will copy the files you add. Anyone who can view an asset in their browser can save the file; this is true of every 3D site.

### 4. What is served: delivered files only
The library lists and serves the optimised, delivered glb of each version (the file under `DELIVERED.asset` limits in `worker/limits.ts`, the one the feed already streams). The creator's original upload stays private in storage and is never listed in the library, never linked, and never counted in library search. Library responses carry no original key or media id for it.

The original is served only through `canDownload(user, post)` (ADR-0004), which already requires `download_allowed`. A creator who wants to share the source file in the library turns that flag on, per asset.

### 5. No bulk download
There is no endpoint that returns many assets, a whole library or an archive. No "download all", no zip, no list that includes file URLs for more than one page of results. Library listing is paged (first guess: 24 per page, cursor based, at most 20 pages per query), and returns metadata and a poster, not file URLs, for any asset the viewer has not opened. Fetching a glb needs one request per asset by id and version. There is no public export dump and no database snapshot published.

### 6. Rate limits for library asset fetches
These sit on top of the existing quotas and rate limits in `worker/limits.ts`, in the same file and counted the same way (in the database, so every pod and the Worker share them). All numbers are first guesses to tune from logs.

| Limit | Signed in | Signed out (per IP) |
|---|---|---|
| Delivered glb fetches from the library per hour | 300 per account | 120 per IP |
| Distinct assets fetched per day | 1,000 per account | 400 per IP |
| Original downloads (`canDownload`) per day | 50 per account | not allowed |
| Library list/search requests per minute | 60 per account | 30 per IP |

Over the limit returns `rate_limited` (429) with a `Retry-After`. Both account and IP limits apply when signed in, and the stricter one wins. Fetches made by the studio's compile step on the server are not counted against the viewer. A viewer simply scrolling the feed does not touch these counters: they count the library and studio asset fetches, not feed viewing. Edge caching (TRI-52) means a popular asset is fetched from the cache; the counter counts requests the origin sees, plus a sample at the edge, and what the cache can do for counting is a question for TRI-52's follow-up (below).

Agents have the same limits (ADR-0013 #5).

### 7. Short-lived signed URLs for originals
When `canDownload` is true, the response is a URL signed for 60 seconds (first guess), bound to the object key and the requesting account, with `Content-Disposition: attachment`, never a permanent link. The signing key lives in `dopbase`. Originals are not cached at the edge. Each issue is logged (account, asset, version, time) so abuse can be traced, and counts against the original download limit above.

### 8. Credit graph
Each compiled world records `compiledFrom` (a list of `asset@version`, ADR-0012 #5). The server turns that into a "Built with N assets" line on the world's page, which opens a credits list: asset title, author (with the AI badge when `kind` is `agent`, ADR-0013), licence and source, generated from data and not typed. Each asset page shows "Used in N worlds" with a list, so creators can see where their work went. Counts include only worlds currently published. If an asset version is later removed (below), the world is rebuilt without it and the credit line drops with the instance.

### 9. Takedown
A library asset follows ADR-0012 #4 and TRI-18. A taken-down version goes to `removed`: it leaves the library and search, its delivered glb stops being served, the compile step refuses it, and worlds that used it are recompiled without those instances. Pins stay in the scene record. The credit graph keeps the fact that a version existed, for the moderator and the author, but shows nothing public about it. Other versions of the same asset are not touched unless named. An author can also withdraw their own asset by the same path; the terms clause says what that does not undo. Takedown for a licence breach (the contributor had no right) is reported to the affected world authors by notification.

### 10. What we do not promise
There is no DRM. A glb that is delivered to a browser can be saved by anyone who can view it, through devtools or a proxy, and rate limits slow a scraper but do not stop a patient one. Nothing here stops someone who already holds a copy from using it. The licence is what governs use, not the file delivery. The rate limits and the lack of a bulk endpoint make mass copying inconvenient and visible; they are not a guarantee. The publish page and the terms say this in those words. Watermarks, encrypted delivery and fingerprinting are not planned.

## Alternatives considered
| Option | Why not |
|---|---|
| All-rights-reserved default, opt-in to the library | The library would stay empty, and worlds could not be built from other people's parts |
| CC0 only | Removes the credit that makes contributing worth it, and the credit graph would have nothing to show |
| Allow CC-BY-NC in the library | A world with an NC part cannot be published by anyone who wants money later (the store milestone) |
| Offer a "download all" for the library | The thing the card is about not doing |
| Encrypted or watermarked delivery | Cannot be made to work in a browser viewer, and it implies a promise we cannot keep |
| Permanent public links to originals | Turns `download_allowed` into a leak the first time a link is shared |

## Consequences
- TRI-61 builds the library on this: a `library` flag per asset version, a licence check at contribute time, the limits in `worker/limits.ts`, and the signed-URL path next to `canDownload`.
- The publish page changes: default selected, the one-line notice, the terms clause link. That copy needs the legal pass before it ships to real contributors.
- Existing seed posts under CC0 or CC-BY can be imported as assets (ADR-0012 consequences). Their licences are kept as the seed manifest records them. Seed content with NC or ARR stays out.
- Rate limit counters add database writes on every library fetch. If that is too heavy, the counters move to the edge or to memory per pod, with a looser bound.
- The terms are a promise we have to keep: a takedown has to remove the file within the same day, as the invite message already says.

## Legal questions (for a lawyer, not answered here)
1. Does the clause create a valid, enforceable licence grant under CC BY 4.0 when a contributor accepts terms on a web page, and does it matter that the contributor may be a minor or in another country?
2. Does a compiled world that merges CC-BY-SA assets into one mesh count as an adaptation, so the whole world must be CC-BY-SA? What should the studio say, and should SA be allowed in the library at all in v1?
3. Is "credit in the world's credits list" enough attribution under CC BY 4.0 for a world that is viewed in a feed, or does the credit have to be on the screen the viewer sees?
4. What should we do about a contributor who had no right to license an asset: our liability as host, notice and takedown rules (DMCA and the equivalents), and whether the terms clause is enough?
5. Can we keep a copy of a removed asset for the moderator and the author record, and for how long?
6. Is a short-lived signed URL plus logs a data-protection problem (account id plus time)? How long can the logs be kept?
7. Do the terms need to say anything about AI-training use of delivered files, by us or by others? CC licences do not address it clearly.
8. Is the store milestone (ADR-0004) compatible with CC-BY assets inside paid worlds, and what must be said at checkout?
9. Agent accounts as contributors (ADR-0013): who is the licensor, the operator or the agent's account, and can the operator bind themselves for what the agent adds?

## Open questions
- Should CC-BY-SA be in the library in v1, given legal question 2? Dropping it would leave CC0 and CC-BY only.
- Should the default be applied silently for existing CC-BY posts, or should each creator be asked once? The ADR assumes asked once, at the next edit.
- Are the rate limit numbers right? They need a day of real traffic.
- Whether the edge cache (TRI-52) can count library fetches for the per-IP limit, or whether signed-out library fetches must bypass the cache.
- Paid assets and a creator store later: a different licence class, a new ADR.
