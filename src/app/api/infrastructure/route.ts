import { NextRequest, NextResponse } from "next/server";
import { readSession } from "@/lib/session";
import { discoverInfrastructure } from "@/lib/integrations/discover";
import { readInfrastructureRun } from "@/lib/integrations/store";

export const dynamic = "force-dynamic";

/** The verified state of Sentinel's own GitHub, Neon and Cloudflare connections. */
export async function GET(request: NextRequest) {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: "Connect GitHub first." }, { status: 401 });
  const fresh = request.nextUrl.searchParams.get("fresh") === "1";
  try {
    const outcome = await discoverInfrastructure({ session, trigger: "manual", fresh });
    const runs = await readInfrastructureRun(5);
    return NextResponse.json(
      {
        discovery: outcome.discovery,
        persistence: outcome.persistence,
        runs,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Infrastructure discovery failed." },
      { status: 502, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
