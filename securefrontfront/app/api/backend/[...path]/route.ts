import { NextResponse, type NextRequest } from "next/server";

type RouteContext = { params: Promise<{ path: string[] }> };

const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "authorization",
  "content-type",
  "cookie",
  "origin",
  "user-agent",
  "x-idempotency-key",
  "x-forwarded-for",
];

/**
 * Same-origin proxy to the Express API. Keeps HttpOnly session cookies on the
 * web app's own origin, so the browser never exposes tokens to client JS and
 * CORS/cross-site cookie rules stay simple.
 */
async function proxy(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const configuredBackendUrl = process.env.BACKEND_API_URL;
  if (!configuredBackendUrl) {
    return NextResponse.json(
      { status: "ERROR", message: "Backend service is not configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { path } = await context.params;
  if (!path?.length) {
    return NextResponse.json(
      { status: "ERROR", message: "Not found." },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const backendUrl = configuredBackendUrl.replace(/\/$/, "");
  const safePath = path.map((segment) => encodeURIComponent(segment)).join("/");
  const search = new URL(request.url).search;
  const target = `${backendUrl}/api/v1/${safePath}${search}`;

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";

  try {
    const upstream = await fetch(target, {
      method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });

    const responseHeaders = new Headers();
    const contentType = upstream.headers.get("content-type");
    if (contentType) responseHeaders.set("content-type", contentType);

    const location = upstream.headers.get("location");
    if (location) responseHeaders.set("location", location);

    responseHeaders.set("cache-control", "no-store");
    responseHeaders.set("referrer-policy", "no-referrer");

    // fetch() may expose multiple Set-Cookie headers through getSetCookie().
    // Node 20+ provides it; fall back to the combined header if unavailable.
    const upstreamHeaders = upstream.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies =
      typeof upstreamHeaders.getSetCookie === "function" ? upstreamHeaders.getSetCookie() : [];

    if (setCookies.length > 0) {
      for (const cookie of setCookies) {
        responseHeaders.append("set-cookie", cookie);
      }
    } else {
      const combined = upstream.headers.get("set-cookie");
      if (combined) responseHeaders.append("set-cookie", combined);
    }

    const body = await upstream.arrayBuffer();
    return new NextResponse(body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return NextResponse.json(
      { status: "ERROR", message: "Backend service is unavailable. Try again shortly." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
