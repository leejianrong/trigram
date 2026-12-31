import { describe, expect, it } from "vitest";
import { fromLocalInput, toLocalInput, utcOffsetLabel } from "../../src/ui/localTime";

describe("local time helpers", () => {
  it("round-trips a datetime-local value through UTC", () => {
    const iso = "2027-03-05T08:30:00.000Z";
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
  });
  it("rejects empty or invalid input", () => {
    expect(fromLocalInput("")).toBeNull();
    expect(fromLocalInput("nope")).toBeNull();
  });
  it("labels the offset", () => expect(utcOffsetLabel()).toMatch(/^UTC[+-]\d\d:\d\d$/));
});
