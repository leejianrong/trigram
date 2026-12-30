import { handleRequest, type AppEnv } from "./app";

/** Cloudflare entry point. Kept until the Node server (server/) has replaced it (ADR-0011). */
export default {
  fetch: (request: Request, env: AppEnv): Promise<Response> => handleRequest(request, env),
};
