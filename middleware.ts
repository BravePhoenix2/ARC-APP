import { NextResponse, type NextRequest } from "next/server";
import { contentSecurityPolicy } from "./lib/contentSecurityPolicy";

export function middleware(request: NextRequest) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = btoa(String.fromCharCode(...bytes));
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV !== "production");
  const headers = new Headers(request.headers);
  // The Node ingress already authenticated pages. Keep its credential out of
  // Next's internal middleware response metadata and React server rendering.
  // API requests skip this middleware and retain their independent proof check.
  headers.delete("x-artic-origin-verify");
  headers.delete("x-artic-client-ip");
  // Both values are always replaced; caller-selected nonces are never trusted.
  headers.set("x-artic-script-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = { matcher: ["/((?!api|_next/static|_next/image|brand/|favicon.ico).*)"] };
