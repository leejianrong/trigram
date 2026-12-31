import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules/", "dist/", "dist-mcp/", ".wrangler/", "coverage/", "playwright-report/", "test-results/", ".claude/worktrees/"] },
  ...tseslint.configs.recommended,
);
