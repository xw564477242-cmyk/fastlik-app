const allowedPaths = [
  /^v1\/session$/,
  /^v1\/cards$/,
  /^v1\/cards\/[^/]+$/,
  /^v1\/cards\/[^/]+\/(?:freeze|unfreeze|transactions)$/,
];

function resolveBackendUrl(path: string[]) {
  const base = process.env.FASTLINK_BACKEND_API_URL?.replace(/\/+$/, "");
  if (!base || !base.startsWith("https://") || !base.endsWith("/api")) {
    throw new Error("Production Backend API is not configured");
  }
  const joined = path.join("/");
  if (!allowedPaths.some((pattern) => pattern.test(joined))) {
    throw new Error("Backend route is not allowed");
  }
  return `${base}/${joined}`;
}

async function proxy(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    const { path } = await context.params;
    const headers = new Headers();
    for (const name of ["accept", "authorization", "content-type", "idempotency-key", "x-trace-id"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const upstream = await fetch(resolveBackendUrl(path), {
      method: request.method,
      headers,
      body: request.method === "GET" ? undefined : await request.arrayBuffer(),
      cache: "no-store",
    });

    const responseHeaders = new Headers({
      "Cache-Control": "no-store",
      "Content-Type": upstream.headers.get("content-type") || "application/json",
    });
    for (const name of ["x-trace-id", "x-request-id"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(await upstream.arrayBuffer(), {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    return Response.json(
      { message: error instanceof Error ? error.message : "Backend proxy unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const dynamic = "force-dynamic";
export const GET = proxy;
export const POST = proxy;
