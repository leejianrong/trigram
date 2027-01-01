# Assets from a source document (TRI-102)

Decision: [ADR-0012 addendum "Asset source documents"](adr/0012-shared-scene-format.md). The editor for it is the studio's [Asset editor](studio.md#asset-editor) (TRI-103); this page is the server side.

An asset is an `asset` post, as in `docs/library.md`. Its geometry can come from an uploaded glb or from a **source document**: a few primitives with colours, groups and pivots. The document is validated by `validateAssetDoc` (`worker/validate/assetDoc.ts`, pure, shared by the server, the pod and the studio), compiled in the optimizer pod by `compileAssetDoc` (`optimizer/compileAsset.ts`) and kept on the asset version.

## Flow
1. `POST /posts` with `kind: "asset"` makes the asset post (a draft). Its asset id is `a-<post id>`.
2. `PUT /api/v1/assets/a-<post id>/doc` with the document as the body saves document version n (`asset_docs`), stores the JSON in the private bucket as the media original, and queues the compile (same path as a scene: `optimizer/assetJob.ts`, presigned URLs only, the pod has no database). It answers `202 {asset_id, post_id, version, media_id, compile: {status: "pending"}}`.
3. The pod fetches the document, validates it again, compiles, checks the glb with the upload validator and the delivered asset caps, optimizes (anchor to the base centre, meshopt), renders the poster and uploads both. The server then fills the media row, publishes the post by the upload rules (scheduling and approval apply) and `syncLibrary` makes the library version. The document is copied onto that version (`assets.source_kind = 'doc'`, `assets.source_doc`). Footprint and triangle count are measured from the glb, never taken from the document.
4. A failed compile keeps the document and stores the typed error (`asset_docs.error`, `media.error_code`); the owner sees it on `GET /assets/:id/doc`. Save a fixed document to try again.

## Routes
| Route | Notes |
|---|---|
| `PUT /assets/:id/doc` | Signed in. Body: the document, at most 16 KB (413 `file_too_large` from `Content-Length` or while reading). 422 `asset_doc_invalid` with `errors: [{path, message}]` (up to 20, paths like `parts[3].size[1]`). 429 over 20 saves an hour per account. 501 `not_supported` without a pod (the Worker), before anything is stored. 404 for a missing asset or someone else's draft, 410 removed, 400 for a world post. Your own asset: a new version. Someone else's: a new asset, below |
| `GET /assets/:id/doc` | The owner: the latest saved document with `status` (`pending`, `ok`, `failed` + `error`), `version` and `asset_version` (the library version it became). Everyone else: the document of the latest live version of a published asset, but only when its licence is CC0, CC-BY or CC-BY-SA and the owner has not turned remixing off (else 403); 404 for an asset that was uploaded as a file |

## Edits by someone else (ADR-0012 #6)
`PUT` on an asset you do not own creates a NEW asset (new post and `a-` id, owned by you, title "Remix of ...") that starts as your document and records `derivedFrom: {asset, version}` on the stored document. The same rules as a world remix (`worker/api/remix.ts`) apply, in the same order: the post licence must be CC0, CC-BY or CC-BY-SA (403 `remix_not_allowed`), the owner's switch (`PATCH /posts/:id {remix_allowed: false}`) must be on, the source must have a document (422 `not_remixable` for an uploaded glb), the chain is at most 20 deep (`remix_too_deep`). The licence is inherited; a CC-BY-SA source locks the new post to CC-BY-SA (403 `licence_locked` on a PATCH to another licence). It reuses the lineage columns of migration 0013 (`forked_from_post`, `forked_from_version`, `lineage_depth`, `root_post`, `sa_locked`); `ancestors()` walks them, so the pod is sent the credit lines of every ancestor and writes them to the glb's root node (`extras.credits`). Later saves by the new owner are versions of their own asset and keep `derivedFrom`.

## In the editor
The asset editor (`docs/studio.md`, "Asset editor") edits `groups` and `parts[].group`: create, rename, delete, assign, pivot (numbers, group centre, part base) and a movement per group, with Preview motion running the feed's `Animator` on the meshes. Only a group with a movement costs a mesh (`splitParts`), shown as Draw calls. The world studio's "Edit a copy in the asset editor" opens a document-based, remixable asset here.

## Limits
All in `ASSET_DOC` (`worker/limits.ts`): 64 parts, 8 groups, sizes 0.01..10 m, segments 3..32, positions and pivots within +-20 m, 16 KB, names 60; `RATE.assetDocsPerHour` (20). The triangle cap is `DELIVERED.asset.maxTriangles`. Hostile documents are small files that declare huge numbers; nothing is built until the validator has passed.

## Storage
Migration 0015 (both dialects): `assets.source_kind` (`upload` default, or `doc`), `assets.source_doc` (at most 16 KB), and `asset_docs` (`post_id`, `version`, `doc`, `media_id`, `status`, `error`), which holds a document and its compile before any `assets` row exists. Versions of a document are never updated except the compile status.
