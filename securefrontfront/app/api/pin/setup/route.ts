import { NextResponse } from "next/server";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { status: "ERROR", message: "Invalid request." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const configuredBackendUrl = process.env.BACKEND_API_URL;
  if (!configuredBackendUrl) {
    return NextResponse.json(
      { status: "ERROR", message: "PIN setup service is not configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const backendUrl = configuredBackendUrl.replace(/\/$/, "");
  try {
    const upstream = await fetch(`${backendUrl}/api/v1/auth/pin/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const responseBody = await upstream.json().catch(() => ({
      status: "ERROR",
      message: "PIN setup could not be completed.",
    }));

    return NextResponse.json(responseBody, {
      status: upstream.status,
      headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  } catch {
    return NextResponse.json(
      { status: "ERROR", message: "PIN setup service is unavailable. Try again shortly." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
