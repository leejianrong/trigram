export interface FollowState { following: boolean; followers: number }

/** Follow or unfollow with the change shown first. `request` resolves to the server's answer, or null on failure, which restores the old state. */
export async function follow(
  s: FollowState,
  on: boolean,
  request: (on: boolean) => Promise<FollowState | null>,
  render: (s: FollowState) => void,
): Promise<"ok" | "error"> {
  render({ following: on, followers: Math.max(0, s.followers + (on ? 1 : -1)) });
  const next = await request(on);
  render(next ?? s);
  return next ? "ok" : "error";
}
