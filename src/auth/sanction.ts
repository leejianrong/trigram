/** The server's plain-words message when a write was refused because the account is suspended or banned (403 account_suspended / account_banned), else null. */
export async function sanctionMessage(res: Response | null): Promise<string | null> {
  if (!res || res.status !== 403) return null;
  const e = ((await res.clone().json().catch(() => null)) as { error?: { code?: string; message?: string } } | null)?.error;
  return e?.code === "account_suspended" || e?.code === "account_banned" ? (e.message ?? null) : null;
}

/** Shows a refusal message in `el` with a link to /notices, where the account can read why and appeal. */
export function showSanction(el: HTMLElement, message: string): void {
  const a = document.createElement("a");
  a.href = "/notices";
  a.textContent = "See details";
  a.dataset.testid = "sanction-details";
  el.replaceChildren(`${message} `, a);
}
