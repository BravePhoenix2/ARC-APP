import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { ORIGIN_CLIENT_IP_HEADER, ORIGIN_VERIFY_HEADER, verifyRenderOrigin } from "./originProtection.ts";

type Environment = Readonly<Record<string, string | undefined>>;
type Handler = (request: IncomingMessage, response: ServerResponse) => unknown | Promise<unknown>;

/** Reject duplicate security headers, even headers Node otherwise keeps only once. */
function securityHeaders(request: IncomingMessage) {
  return { get(name: string): string | null {
    const values: string[] = [];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      if (request.rawHeaders[index].toLowerCase() === name) values.push(request.rawHeaders[index + 1]);
    }
    return values.length === 1 ? values[0] : null;
  } };
}

function deny(request: IncomingMessage, response: ServerResponse, status: number) {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", Connection: "close" });
  response.end(status === 503 ? "Origin protection is not configured.\n" : "Forbidden.\n");
  request.resume();
}

/** An HTTP boundary before Next.js: no path, method, asset or health bypass. */
export function createRenderServer(handler: Handler, env: Environment = process.env) {
  const environment: Environment = { ...env, RENDER: "true" };
  const listener = (request: IncomingMessage, response: ServerResponse) => {
    const verified = verifyRenderOrigin(securityHeaders(request), environment);
    if (!verified.allowed) { deny(request, response, verified.status); return; }
    if (!request.url?.startsWith("/") || request.url.startsWith("//")) { deny(request, response, 403); return; }
    // Next must not derive origins, redirects or network identities from a
    // client-selected forwarding chain or its internal middleware headers.
    for (const name of Object.keys(request.headers)) {
      if (name === "forwarded" || name === "x-real-ip" || name === "true-client-ip" ||
          name === "cf-connecting-ip" || name === "x-vercel-forwarded-for" ||
          name.startsWith("x-forwarded-") || name.startsWith("x-middleware-") || name.startsWith("x-invoke-")) delete request.headers[name];
    }
    request.headers.host = verified.host;
    request.headers["x-forwarded-host"] = verified.host;
    request.headers["x-forwarded-proto"] = "https";
    request.headers["x-forwarded-port"] = "443";
    request.headers["x-forwarded-for"] = verified.clientIp;
    request.headers[ORIGIN_CLIENT_IP_HEADER] = verified.clientIp;
    // Retained only on the server request for the API/cron defense-in-depth check.
    request.headers[ORIGIN_VERIFY_HEADER] = environment.ARTIQ_ORIGIN_VERIFY_SECRET;
    try {
      void Promise.resolve(handler(request, response)).catch(() => {
        if (response.headersSent) response.destroy();
        else deny(request, response, 503);
      });
    } catch {
      if (response.headersSent) response.destroy();
      else deny(request, response, 503);
    }
  };
  const server = createServer({ maxHeaderSize: 16_384 }, listener);
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;
  server.on("checkContinue", (request, response) => {
    const verified = verifyRenderOrigin(securityHeaders(request), environment);
    if (!verified.allowed) deny(request, response, verified.status);
    else { response.writeContinue(); listener(request, response); }
  });
  // The production app has no WebSocket endpoint. Do not leave an upgrade path
  // outside the HTTP guard; local next dev retains its own HMR server.
  server.on("upgrade", (_request, socket) => {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  });
  return server;
}
