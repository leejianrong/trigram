import { describe, expect, it } from "vitest";
import { activate, deactivate, failed, initial, loaded } from "../../src/feed/itemState";

describe("feed item state", () => {
  it("goes poster -> loading -> live", () => {
    const loading = activate(initial());
    expect(loading.state).toBe("loading");
    expect(loaded(loading, loading.generation).state).toBe("live");
  });

  it("ignores a load result from an earlier activation", () => {
    const first = activate(initial());
    const second = activate(deactivate(first));
    expect(loaded(second, first.generation).state).toBe("loading");
    expect(failed(second, first.generation).state).toBe("loading");
  });

  it("ignores a load result after the item was deactivated", () => {
    const first = activate(initial());
    const away = deactivate(first);
    expect(loaded(away, first.generation).state).toBe("poster");
  });

  it("can retry after an error", () => {
    const first = activate(initial());
    const err = failed(first, first.generation);
    expect(err.state).toBe("error");
    expect(activate(err).state).toBe("loading");
  });
});
