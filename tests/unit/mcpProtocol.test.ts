import { describe, expect, it } from "vitest";
import { checkArgs, createHandler, lineSplitter, MAX_LINE, serveStdio, textResult, type ToolSpec } from "../../mcp/rpc";

const echo: ToolSpec = {
  name: "echo", description: "echo", inputSchema: { type: "object", properties: { n: { type: "integer", minimum: 1, maximum: 5 }, s: { type: "string", maxLength: 3 } }, required: ["n"], additionalProperties: false },
  run: async (a) => textResult({ got: a }),
};
const boom: ToolSpec = { name: "boom", description: "", inputSchema: { type: "object" }, run: async () => { throw new Error("secret-ish detail"); } };
const mk = () => createHandler({ name: "t", version: "1" }, [echo, boom]);
const rpc = (method: string, params?: unknown, id: number | null = 1) => ({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, ...(params === undefined ? {} : { params }) });

describe("mcp handshake", () => {
  it("negotiates the protocol version and declares tools", async () => {
    const h = mk();
    const r = (await h.handle(rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "c", version: "1" } }))) as { result: { protocolVersion: string; capabilities: { tools: object }; serverInfo: { name: string } } };
    expect(r.result.protocolVersion).toBe("2025-03-26");
    expect(r.result.capabilities.tools).toBeDefined();
    expect(r.result.serverInfo.name).toBe("t");
    const newer = (await h.handle(rpc("initialize", { protocolVersion: "2099-01-01" }))) as { result: { protocolVersion: string } };
    expect(newer.result.protocolVersion).toBe("2025-06-18");
  });
  it("answers ping, ignores notifications, lists tools", async () => {
    const h = mk();
    expect(await h.handle(rpc("ping"))).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(await h.handle(rpc("notifications/initialized", undefined, null))).toBeUndefined();
    expect(await h.handle(rpc("nope/nothing", undefined, null))).toBeUndefined();
    const l = (await h.handle(rpc("tools/list"))) as { result: { tools: { name: string; inputSchema: object }[] } };
    expect(l.result.tools.map((t) => t.name)).toEqual(["echo", "boom"]);
  });
  it("uses JSON-RPC error codes", async () => {
    const h = mk();
    expect(JSON.parse((await h.handleLine("{nope"))!)).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    expect((await h.handle(rpc("who/knows")) as { error: { code: number } }).error.code).toBe(-32601);
    expect((await h.handle({ hello: 1 }) as { error: { code: number } }).error.code).toBe(-32600);
    expect((await h.handle([rpc("ping")]) as { error: { code: number } }).error.code).toBe(-32600);
    expect((await h.handle(rpc("tools/call", { name: "missing" })) as { error: { code: number } }).error.code).toBe(-32602);
  });
});

describe("mcp tools/call", () => {
  it("runs a tool and returns text content", async () => {
    const r = (await mk().handle(rpc("tools/call", { name: "echo", arguments: { n: 2 } }))) as { result: { content: { text: string }[]; isError?: boolean } };
    expect(JSON.parse(r.result.content[0]!.text)).toEqual({ got: { n: 2 } });
    expect(r.result.isError).toBeUndefined();
  });
  it("bad arguments are an isError result, not a protocol error", async () => {
    for (const args of [{}, { n: "x" }, { n: 9 }, { n: 1, extra: 1 }, { n: 1.5 }, { n: 1, s: "toolong" }]) {
      const r = (await mk().handle(rpc("tools/call", { name: "echo", arguments: args }))) as { result: { isError: boolean; content: { text: string }[] } };
      expect(r.result.isError).toBe(true);
      expect(JSON.parse(r.result.content[0]!.text).error.code).toBe("invalid_arguments");
    }
  });
  it("a tool that throws becomes a generic isError without its message", async () => {
    const r = JSON.stringify(await mk().handle(rpc("tools/call", { name: "boom", arguments: {} })));
    expect(r).toContain('"isError":true');
    expect(r).not.toContain("secret-ish");
  });
  it("bounds output size", () => {
    const t = textResult({ big: "x".repeat(50_000) });
    expect(t.content[0]!.text.length).toBeLessThan(11_000);
    expect(JSON.parse(t.content[0]!.text).truncated).toBe(true);
  });
  it("notifications/cancelled aborts a running call", async () => {
    let seen: AbortSignal | undefined;
    const slow: ToolSpec = { name: "slow", description: "", inputSchema: { type: "object" }, run: (_a, { signal }) => new Promise((res) => { seen = signal; signal.addEventListener("abort", () => res(textResult("aborted"))); }) };
    const h = createHandler({ name: "t", version: "1" }, [slow]);
    const p = h.handle(rpc("tools/call", { name: "slow" }, 7));
    await new Promise((r) => setTimeout(r, 5));
    await h.handle(rpc("notifications/cancelled", { requestId: 7 }, null));
    await p;
    expect(seen?.aborted).toBe(true);
  });
});

describe("framing", () => {
  it("joins partial chunks, splits several messages in one chunk, tolerates CRLF and blank lines, and keeps multibyte characters whole", () => {
    const lines: string[] = [];
    const s = lineSplitter((l) => lines.push(l), () => undefined);
    s.push('{"a":');
    s.push("1}\n{\"b\":2}\r\n\n{\"c\":3}");
    s.push("\n");
    const bytes = new TextEncoder().encode('{"d":"é"}\n');
    s.push(bytes.slice(0, 7)); // splits the two-byte character
    s.push(bytes.slice(7));
    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}', '{"d":"é"}']);
  });
  it("drops an oversize line once and recovers on the next", () => {
    const lines: string[] = [];
    let over = 0;
    const s = lineSplitter((l) => lines.push(l), () => over++);
    s.push("x".repeat(MAX_LINE + 10));
    s.push("more\nok\n");
    expect(over).toBe(1);
    expect(lines).toEqual(["ok"]);
  });
  it("serves a stream: one response per request, in lines, nothing for notifications", async () => {
    const out: string[] = [];
    const input = (async function* () {
      yield '{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n{bad\n{"jsonrpc":"2.0","id"';
      yield ':2,"method":"ping"}';
    })();
    await serveStdio(mk(), input, (s) => out.push(s));
    const msgs = out.map((l) => { expect(l.endsWith("\n")).toBe(true); return JSON.parse(l); });
    expect(msgs).toHaveLength(3);
    expect(msgs.map((m) => m.id ?? m.error?.code).sort()).toEqual([-32700, 1, 2].sort());
  });
});

describe("checkArgs", () => {
  it("checks enums, arrays and nested objects", () => {
    const s = { type: "object" as const, properties: { e: { type: "string" as const, enum: ["a", "b"] as const }, l: { type: "array" as const, items: { type: "number" as const }, maxItems: 2 } } };
    expect(checkArgs(s, { e: "a", l: [1] })).toEqual([]);
    expect(checkArgs(s, { e: "c", l: [1, "x", 3] }).length).toBe(3);
  });
});
