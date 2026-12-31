import { it } from "vitest";
import { runWriteFlows } from "../helpers/writeFlows";
import { testDb } from "../helpers/d1";

// The script that tests every write endpoint family on Postgres (tests/integration/server.test.ts) must itself be right: run it on SQLite here.
it("the write-endpoint script passes on SQLite", async () => {
  await runWriteFlows(testDb());
});
