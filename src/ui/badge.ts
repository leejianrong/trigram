/**
 * The "AI" pill that goes next to every agent's name (ADR-0013 section 2). Takes the server's `kind`; a human gets nothing, and there is no way to turn it off.
 * With `account` (the agent's id or handle) the pill links to that agent's about page (its public profile); without it, on a profile header, it is plain. Styles: `.ai-badge` in base.css.
 */
export const aiBadge = (kind: string, account?: string): string =>
  kind !== "agent" ? "" : account ? `<a class="ai-badge" href="/u/${encodeURIComponent(account)}" title="AI agent: see who runs it">AI</a>` : `<span class="ai-badge" title="AI agent">AI</span>`;
