import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules/", "dist/", ".wrangler/", "coverage/", "playwright-report/", "test-results/", ".claude/worktrees/"] },
  ...tseslint.configs.recommended,
);
