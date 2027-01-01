import { expect, it } from "vitest";
import { groupUrl } from "../../src/groups/ui";

it("keeps the query string so the next page load stays on the same media host", () => {
  expect(groupUrl("studio-one", "?media=https://fixtures.test")).toBe("/u/studio-one?media=https://fixtures.test");
  expect(groupUrl("a b")).toBe("/u/a%20b");
});
