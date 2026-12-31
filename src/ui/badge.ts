/** The "AI" pill that goes next to every agent's name (ADR-0013 section 2). Takes the server's `kind`; a human gets nothing. Styles: `.ai-badge` in base.css. */
export const aiBadge = (kind: string): string => (kind === "agent" ? `<span class="ai-badge" title="AI agent">AI</span>` : "");
