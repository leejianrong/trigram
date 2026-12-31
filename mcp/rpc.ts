// Minimal MCP over stdio: JSON-RPC 2.0, newline-delimited messages. Only what an agent needs: initialize, tools/list, tools/call, ping.
// No I/O here except the stdio adapter at the bottom; the handler is a pure async function so tests drive it directly.

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export interface ToolResult { content: { type: "text"; text: string }[]; isError?: boolean }
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Schema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
  run(args: Record<string, unknown>, ctx: { signal: AbortSignal }): Promise<ToolResult>;
}
export interface Schema {
  type: "object" | "string" | "number" | "integer" | "boolean" | "array";
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  enum?: readonly (string | number)[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  minLength?: number;
  items?: Schema;
  maxItems?: number;
  additionalProperties?: boolean;
}

export const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MAX_LINE = 4 * 1024 * 1024;

const ERR = { parse: -32700, request: -32600, method: -32601, params: -32602, internal: -32603 } as const;
const fail = (id: Json, code: number, message: string) => ({ jsonrpc: "2.0" as const, id, error: { code, message } });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Checks tool arguments against the small subset of JSON Schema the tools use. Returns messages, empty when fine. */
export function checkArgs(schema: Schema, value: unknown, path = "arguments"): string[] {
  const errs: string[] = [];
  const t = typeof value;
  switch (schema.type) {
    case "object": {
      if (!isObj(value)) return [`${path} must be an object`];
      for (const k of schema.required ?? []) if (value[k] === undefined) errs.push(`${path}.${k} is required`);
      for (const [k, v] of Object.entries(value)) {
        const sub = schema.properties?.[k];
        if (!sub) { if (schema.additionalProperties === false) errs.push(`${path}.${k} is not a known field`); continue; }
        if (v !== undefined) errs.push(...checkArgs(sub, v, `${path}.${k}`));
      }
      return errs;
    }
    case "string":
      if (t !== "string") return [`${path} must be a string`];
      if (schema.maxLength !== undefined && (value as string).length > schema.maxLength) errs.push(`${path} is at most ${schema.maxLength} characters`);
      if (schema.minLength !== undefined && (value as string).length < schema.minLength) errs.push(`${path} is at least ${schema.minLength} characters`);
      break;
    case "number":
    case "integer": {
      if (t !== "number" || !Number.isFinite(value)) return [`${path} must be a finite number`];
      if (schema.type === "integer" && !Number.isInteger(value)) errs.push(`${path} must be a whole number`);
      if (schema.minimum !== undefined && (value as number) < schema.minimum) errs.push(`${path} must be at least ${schema.minimum}`);
      if (schema.maximum !== undefined && (value as number) > schema.maximum) errs.push(`${path} must be at most ${schema.maximum}`);
      break;
    }
    case "boolean":
      if (t !== "boolean") return [`${path} must be true or false`];
      break;
    case "array":
      if (!Array.isArray(value)) return [`${path} must be a list`];
      if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${path} has at most ${schema.maxItems} items`);
      if (schema.items) value.slice(0, 100).forEach((v, i) => errs.push(...checkArgs(schema.items!, v, `${path}[${i}]`)));
      break;
  }
  if (schema.enum && !schema.enum.includes(value as string | number)) errs.push(`${path} must be one of ${schema.enum.join(", ")}`);
  return errs;
}

export const textResult = (data: unknown, isError = false, maxChars = 20_000): ToolResult => {
  let text = JSON.stringify(data) ?? "null";
  if (text.length > maxChars) text = JSON.stringify({ truncated: true, total_chars: text.length, preview: text.slice(0, Math.floor(maxChars / 2)) });
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
};

export interface ServerInfo { name: string; version: string; instructions?: string }

/** The MCP request handler. `handle` returns the response object, or undefined for a notification. It never throws. */
export function createHandler(info: ServerInfo, tools: ToolSpec[]) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const inflight = new Map<string | number, AbortController>();

  async function handle(msg: unknown): Promise<object | undefined> {
    if (!isObj(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(isObj(msg) && (typeof msg.id === "string" || typeof msg.id === "number") ? msg.id : null, ERR.request, "Invalid Request");
    const id = msg.id;
    const isNote = id === undefined;
    if (!isNote && typeof id !== "string" && typeof id !== "number") return fail(null, ERR.request, "Invalid Request: id must be a string or number");
    const params = isObj(msg.params) ? msg.params : {};
    const ok = (result: unknown) => (isNote ? undefined : { jsonrpc: "2.0", id, result });
    const err = (code: number, message: string) => (isNote ? undefined : fail(id as Json, code, message));
    switch (msg.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        const version = typeof asked === "string" && (SUPPORTED_VERSIONS as readonly string[]).includes(asked) ? asked : SUPPORTED_VERSIONS[0];
        return ok({ protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: { name: info.name, version: info.version }, ...(info.instructions ? { instructions: info.instructions } : {}) });
      }
      case "ping":
        return ok({});
      case "notifications/initialized":
        return undefined;
      case "notifications/cancelled": {
        const rid = params.requestId;
        if (typeof rid === "string" || typeof rid === "number") inflight.get(rid)?.abort();
        return undefined;
      }
      case "tools/list":
        return ok({ tools: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) })) });
      case "tools/call": {
        const tool = typeof params.name === "string" ? byName.get(params.name) : undefined;
        if (!tool) return err(ERR.params, `Unknown tool: ${String(params.name).slice(0, 60)}`);
        const args = params.arguments === undefined ? {} : params.arguments;
        const problems = checkArgs(tool.inputSchema, args);
        if (problems.length) return ok(textResult({ error: { code: "invalid_arguments", message: problems.slice(0, 8).join("; ") } }, true));
        const ac = new AbortController();
        if (!isNote) inflight.set(id as string | number, ac);
        try {
          return ok(await tool.run(args as Record<string, unknown>, { signal: ac.signal }));
        } catch (e) {
          // Tools return their own errors; this is the last net. The message is generic: an unexpected exception could carry anything.
          process.stderr.write(`tool ${tool.name} threw: ${e instanceof Error ? e.name : "unknown"}\n`);
          return ok(textResult({ error: { code: "internal", message: "The tool failed unexpectedly" } }, true));
        } finally {
          if (!isNote) inflight.delete(id as string | number);
        }
      }
      default:
        return err(ERR.method, `Method not found: ${msg.method.slice(0, 60)}`);
    }
  }

  /** One raw line: parse, handle, return the serialized response (or null). */
  async function handleLine(line: string): Promise<string | null> {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return JSON.stringify(fail(null, ERR.parse, "Parse error"));
    }
    const res = await handle(msg);
    return res ? JSON.stringify(res) : null;
  }
  return { handle, handleLine };
}

/** Splits a byte or string stream into lines, however the chunks fall. A line over MAX_LINE is dropped and reported once. */
export function lineSplitter(onLine: (line: string) => void, onOversize: () => void) {
  const dec = new TextDecoder("utf-8");
  let buf = "";
  let skipping = false;
  return {
    push(chunk: string | Uint8Array) {
      buf += typeof chunk === "string" ? chunk : dec.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (skipping) skipping = false;
        else if (line.trim()) onLine(line);
      }
      if (buf.length > MAX_LINE) {
        buf = "";
        if (!skipping) { skipping = true; onOversize(); }
      }
    },
    end() {
      const rest = buf.trim();
      buf = "";
      if (rest && !skipping) onLine(rest);
    },
  };
}

/** Wires a handler to a readable and a writable. Resolves when the input ends and every response is written. */
export function serveStdio(handler: ReturnType<typeof createHandler>, input: AsyncIterable<string | Uint8Array>, write: (s: string) => void): Promise<void> {
  const pending = new Set<Promise<void>>();
  const run = (p: Promise<string | null>) => {
    const t: Promise<void> = p.then((out) => { if (out) write(out + "\n"); }).catch(() => undefined).finally(() => pending.delete(t));
    pending.add(t);
  };
  const split = lineSplitter((line) => run(handler.handleLine(line)), () => write(JSON.stringify(fail(null, ERR.parse, "Message too large")) + "\n"));
  return (async () => {
    for await (const chunk of input) split.push(chunk);
    split.end();
    await Promise.all(pending);
  })();
}
