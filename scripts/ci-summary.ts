/** Reads Playwright's JSON report: prints a job summary, warns about flaky (retried) tests and enforces a wall-clock budget. */
export interface Row { title: string; status: "expected" | "unexpected" | "flaky" | "skipped"; ms: number }

interface Suite { suites?: Suite[]; specs?: { title: string; tests: { status: Row["status"]; results: { duration: number }[] }[] }[] }
export interface Report { suites: Suite[]; stats: { duration: number } }

export function rows(report: Report): Row[] {
  const out: Row[] = [];
  const walk = (s: Suite) => {
    for (const spec of s.specs ?? []) for (const t of spec.tests) out.push({ title: spec.title, status: t.status, ms: t.results.reduce((n, r) => n + r.duration, 0) });
    s.suites?.forEach(walk);
  };
  report.suites.forEach(walk);
  return out;
}

export function summarize(report: Report, budgetS: number | null): { markdown: string; flaky: string[]; overBudget: boolean; failed: number } {
  const all = rows(report);
  const wallS = Math.round(report.stats.duration / 1000);
  const flaky = all.filter((r) => r.status === "flaky").map((r) => r.title);
  const failed = all.filter((r) => r.status === "unexpected").length;
  const overBudget = budgetS !== null && wallS > budgetS;
  const slowest = [...all].sort((a, b) => b.ms - a.ms).slice(0, 5);
  const markdown = [
    `### e2e: ${all.length} tests, ${wallS} s wall${budgetS !== null ? ` (budget ${budgetS} s${overBudget ? ", OVER" : ""})` : ""}`,
    `failed ${failed}, flaky ${flaky.length}, skipped ${all.filter((r) => r.status === "skipped").length}`,
    ...(flaky.length ? ["", "Flaky (passed only on retry, fix these):", ...flaky.map((t) => `- ${t}`)] : []),
    "",
    "Slowest:",
    ...slowest.map((r) => `- ${(r.ms / 1000).toFixed(1)} s ${r.title}`),
  ].join("\n");
  return { markdown, flaky, overBudget, failed };
}

if (process.argv[1]?.endsWith("ci-summary.ts")) {
  const { readFileSync, appendFileSync } = await import("node:fs");
  const budget = process.env.E2E_BUDGET_S ? Number(process.env.E2E_BUDGET_S) : null;
  const res = summarize(JSON.parse(readFileSync(process.argv[2] ?? "test-results/results.json", "utf8")) as Report, budget);
  console.log(res.markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${res.markdown}\n`);
  for (const t of res.flaky) console.log(`::warning title=Flaky e2e test::${t} passed only on retry`);
  if (res.overBudget) {
    console.log(`::error title=e2e over its time budget::${budget} s`);
    process.exit(1);
  }
}
