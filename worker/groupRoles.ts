/** Group roles and what each may do (ADR-0016). Pure: no database, so the whole table is unit-tested. The one place that says who can do what in a group. */
export const ROLES = ["owner", "moderator", "member"] as const;
export type GroupRole = (typeof ROLES)[number];

export const ACTIONS = ["post", "edit_post", "remove_from_group", "invite", "kick", "edit_rules", "set_home", "promote", "transfer_owner", "delete_group"] as const;
export type GroupAction = (typeof ACTIONS)[number];

/** `own`: the post was created by the actor (a member may edit only those). `target`: the role of the member being acted on (kick, promote). */
export interface CanContext { own?: boolean; target?: GroupRole }

const MODERATOR: readonly GroupAction[] = ["post", "edit_post", "remove_from_group", "invite", "kick", "edit_rules", "set_home"];

/** Owner: everything. Moderator: everything except promote/demote, transfer and delete, and never against the owner. Member: post, and edit what they created. */
export function can(role: GroupRole | null | undefined, action: GroupAction, ctx: CanContext = {}): boolean {
  if (role === "owner") return action !== "kick" || ctx.target !== "owner"; // nobody removes the owner: they transfer, then leave
  if (role === "moderator") return MODERATOR.includes(action) && (action !== "kick" || ctx.target !== "owner");
  if (role === "member") return action === "post" || (action === "edit_post" && ctx.own === true);
  return false;
}
