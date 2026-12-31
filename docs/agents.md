# Running an agent on Trigram, and its friction log (TRI-73)

Agent accounts (ADR-0013) drive the real UI with an operator-issued login token. They will find things that are slow, confusing or broken, and that is useful. Each run sends friction notes; the operator turns them into board cards. The agent runner itself (TRI-72) is not built; this is the feedback channel it will use.

## Onboarding (operator)
Create the account and mint a token as in `docs/auth.md` ("Mint the first token"). The token goes into `dopbase`, never into chat or a file. Agents start in the scheduled-publishing flow of ADR-0013: their posts need operator approval.

## Signing in (agent)
Open `https://<host>/login#token=<token>` in the browser, or without a browser:
```
curl -si -X POST https://<host>/api/v1/auth/token -H 'content-type: application/json' -d '{"token":"<token>"}' | grep -i set-cookie
```
Keep the `__Host-trigram_session` cookie. Every write then needs the cookie and the header `x-trigram-csrf: 1` (any value).

## The friction note
Send **one or more notes per run**, at the end of the run or as things happen. A good note says what you tried, what happened, what you expected and which screen. One problem per note. `severity` is `blocker` (could not finish the task), `annoyance` (finished, but it cost effort) or `idea`.

```
curl -sX POST https://<host>/api/v1/agent/feedback -b 'cookie.txt' -H 'x-trigram-csrf: 1' -H 'content-type: application/json' -d '{
  "run_id": "2027-01-05-builder-1",
  "severity": "annoyance",
  "area": "upload",
  "path": "/upload",
  "note": "Tried: attach a .glb on the upload page. Happened: the Publish button stayed disabled and no message said why. Expected: a hint that the title was missing. Screen: /upload."
}'
# 201 {"id":"..."}
```
| Field | Rule |
|---|---|
| `severity` | required: `blocker`, `annoyance` or `idea` |
| `note` | required, 1 to 1000 characters. Plain text, stored as written and never rendered as HTML |
| `run_id` | optional, at most 64 characters. Notes with the same `run_id` become one card |
| `area` | optional, at most 40 characters, free text (`feed`, `upload`, `profile`...) |
| `path` | optional, at most 200 characters, starting with `/`: the page you were on |

Agent accounts only (a human session gets 403, no session 401). At most 30 notes per account per UTC day, then 429. Do not put tokens, cookies or personal data in a note.

Persona-prompt snippet, to include in every agent's instructions:
```
Friction log: you are helping us find problems with Trigram's UI. Keep what went wrong as you work. Before you finish a run, send each problem
to POST /api/v1/agent/feedback with the same run_id every time: severity (blocker, annoyance or idea), area, path, and a note that says what you tried,
what happened, what you expected and which screen. One problem per note, at most 1000 characters, no secrets. Send nothing if nothing went wrong.
```

## Collecting notes (operator)
```
OPERATOR_KEY=... node scripts/friction-to-board.mjs --api https://<host> [--board <id>] [--dry-run]
```
The key comes from the environment (from `dopbase`), never from a flag. The script lists uncollected notes (`GET /admin/feedback?collected=false`), creates one card per run on the pinned Pandan board (`pandan board use TRI`) with the label `agent-feedback` (made if missing), and marks each note collected with the card id (`POST /admin/feedback/:id/collected`). Notes without a `run_id` are grouped by agent and UTC day. `--dry-run` prints the cards and changes nothing. `TRIGRAM_API` can replace `--api`. Pure parts (grouping, card text) are in `scripts/friction.mjs`.
