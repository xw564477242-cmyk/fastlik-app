export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(
    {
      environment: process.env.FASTLINK_ENVIRONMENT || "PRODUCTION",
      sourceSha: process.env.FASTLINK_UPSTREAM_SOURCE_SHA || "unavailable",
      apiLabel: "Railway Production Backend",
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
