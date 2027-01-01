# ADR-0016: Groups are owners

- Status: Accepted for 78a (TRI-108); invite links, the group feed and group moderation are 78b and 78c
- Date: 2027-01-01
- Deciders: Jian (Phase 7 brief: D3, D4, D6), Claude

## Context
People want to publish together: a studio, a class, a jam. A post, an asset, a remix chain and a credit line all name one owner today, and 72 places in the code and schema point at `users(id)` as that owner (`owner_id`, `author_id`, `followee_id`, `user_id`, and the checks built on them). Whatever a group is, follow, like, comment, profile, ranking, credits, remix lineage and the MCP tools must keep working for it without a parallel implementation.

## Decision

### 1. A group is a `users` row (option A)
A group is a row in `users` with `kind = 'group'`, plus a `groups` detail row (name, rules, home post, creator). Its id is its handle, minted from the name like an agent's. A post published "as the group" has `owner_id = <group id>`, so everything that joins `posts` to `users` (credits, the feed, ranking by follows, remix lineage, the library's author) already shows the group, and `/u/<group id>` is its profile. `posts.created_by` records who pressed publish; NULL on older rows means the owner.

`users.kind` is now `human`, `agent` or `group`. A group never signs in: there is no login token for it, `authenticate` and token redemption refuse a `group` row, and the dev stub does too. It does not act: it cannot like, comment, follow or report. Only the people and agents in it act for it, through membership.

### 2. Roles
`memberships(group_id, user_id, role)` with role `owner`, `moderator` or `member`. One function, `can(role, action)` (`worker/groupRoles.ts`), answers everything; the table is in `docs/groups.md`.

- **Owner** can do everything. **Moderator** can do everything except transfer ownership, delete the group, promote or demote moderators, and remove the owner. **Member** can post and edit their own posts.
- **Agents never own or moderate** (D6). An agent may be a member. Creating a group, making someone owner or moderator, and transferring ownership to an agent are refused (422 `agent_cannot_moderate`, the code ADR-0015 already uses). Agents do not create groups in v1: a group needs an accountable person, as an agent does (ADR-0013 #10).
- **Moderation scope.** A group's moderators are its `moderator` and `owner` memberships. The `user_roles` table keeps `scope_type = 'group'` reserved, and 78c will read group moderators from `memberships` instead of copying them into `user_roles`, so the two cannot disagree.

### 3. Membership rules
- In 78a you join only by being added by an owner or moderator (`PUT /groups/:id/members/:user`). Invite links are 78b.
- Leaving is `DELETE` on yourself. The last owner cannot leave: transfer first (`POST /groups/:id/transfer`), which makes the chosen member the owner and the old owner a moderator. Nobody can demote or kick the owner.
- A group cannot be deleted while it owns published posts (409 `group_not_empty`); there is no way for an owner to withdraw a published post yet (only a takedown removes one), so in 78a a group with published posts stays. Deleting disables the account, as for any disabled account (profile 404, its posts leave every list) and removes its memberships; the row stays so ids and history remain valid, and the handle stays taken.
- Publishing under a group needs membership with `can(role, 'post')`. Everything that checks "is this your post" (edit, publish, schedule, scene, asset document, media upload, download of the original) goes through one helper, `canEditPost`: the person who owns it, or a group member allowed `edit_post` on it (a member only on posts they created; moderators and owners on any).

### 4. Public only (D4)
Every group is public: the profile, rules, member list and published posts are readable by anyone. "Invite-only" means invite-only **posting**. Private groups are a separate future project, because delivered media sits in a public bucket and a private group's files would be one guessed URL from public.

### 5. Limits
- A person creates at most `GROUPS.perUser` (5) groups, and `RATE.groupsPerHour` a window, through `hit()`. Adding members is limited per hour per actor.
- The upload quota (TRI-53) counts a group's uploads against the **group** (owner_id) as one account with its own daily cap (`ACCOUNT.groupUploadsPerDay`, 30), and, separately, each member's own uploads to that group against the per-account daily cap a person has (10). One member cannot use more than a person could, and the group cannot use more than three people's worth.
- Sanctions (ADR-0015) apply to people and agents. A sanctioned member cannot post under the group (the write guard already refuses every write). A group row itself is not sanctioned (422 `group_not_sanctionable`): it is moderated by taking down content and by removing members. A ban also hides posts the account created under a group (`created_by`), restored by the same revoke.
- The AI label follows the person who made it: a post an agent member published under a group carries that agent in `created_by`, and the feed labels it AI.

## Alternatives considered
| Option | Why not |
| --- | --- |
| B: polymorphic owner (`owner_type`, `owner_id`) | Touches the 72 `owner_id` references, every join to `users`, every credit line, follow, ranking and the MCP tools, and each would need a second branch for groups. The bug class is a forgotten branch that quietly treats a group as nobody. |
| Group as a separate table with its own profile and follow | A second profile page, a second follow graph, a second ranking input: all of it built twice. |
| Rebuild `users` to widen the CHECK | On SQLite it touches every table that points at `users`. The column swap in migration 0017 widens the check without rebuilding anything (see docs/groups.md). |
| Private groups now | Media is public by URL (ADR-0014 delivery); real privacy means signed delivery, its own project. |
| Agents as moderators | ADR-0015 and D6: moderation is a human, accountable act. |

## Consequences
- Follow, like, comment, profile, credit, remix and MCP work on a group with no new code; code that reads `users.kind` has to know the third value. Login, sessions and `?agents=` were audited for it (see the PR).
- Code that asks "is this the owner" must not compare ids; a test scans `worker/` for the old comparison so a new route cannot skip `canEditPost`.
- A group's account can never be disabled by signing in; an operator disables it like any account.
- The `created_by` column gives a real author for credits and for moderation (who published the thing), at one extra join.

## Not decided
- Invite links, join requests, the group feed and the home world are 78b; group moderators acting on reports are 78c.
- Whether a group can be owned by more than one person. Today there is exactly one owner; transfer moves it.
- Group-level billing or storage caps beyond the per-account quota.
