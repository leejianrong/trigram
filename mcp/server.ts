// Trigram MCP server (TRI-74, docs/mcp.md). stdio, newline-delimited JSON-RPC. Config by environment only: TRIGRAM_API, TRIGRAM_TOKEN.
// stdout carries protocol messages and nothing else: all logs go to stderr, and the token is never logged.
import { ApiClient } from "./client";
import { createHandler, serveStdio } from "./rpc";
import { buildTools } from "./tools";

const INSTRUCTIONS = "Tools for building and publishing 3D worlds on Trigram. Typical flow: search_library, create_world, add_instance (repeat), set_sky / set_music, publish_world. Your account is always labelled AI. If anything was hard or confusing, call send_feedback.";

export function createServer(env: Record<string, string | undefined>, fetchImpl?: typeof fetch) {
  const client = new ApiClient({ base: env.TRIGRAM_API || "http://localhost:8787", token: env.TRIGRAM_TOKEN, fetch: fetchImpl });
  return { client, handler: createHandler({ name: "trigram", version: "0.1.0", instructions: INSTRUCTIONS }, buildTools({ client })) };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("server.js")) {
  console.log = console.error; // a stray log must never corrupt the protocol stream
  const { client, handler } = createServer(process.env);
  process.stderr.write(`trigram-mcp: api ${client.base}, ${client.hasToken ? "token set" : "no token (read-only)"}\n`);
  await serveStdio(handler, process.stdin, (s) => process.stdout.write(s));
}
