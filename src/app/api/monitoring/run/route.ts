import { NextRequest, NextResponse } from "next/server";
import { discoverInfrastructure } from "@/lib/integrations/discover";
import { readCentralCredentials } from "@/lib/integrations/credentials";

export const dynamic = "force-dynamic";

/**
 * Scheduled monitoring entry point.
 *
 * GitHub Actions calls this every 15 minutes with `Authorization: Bearer
 * $MONITORING_CRON_SECRET`. It runs with the central organization credential so
 * monitoring never depends on a person being signed in. If the secret is not
 * configured the route refuses to run instead of monitoring with a user session.
 */

function sameSecret(provided: string, expected: string): boolean {
  if (provided.length !== expected.length) return false;
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) {
    mismatch |= provided.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return mismatch === 0;
}

export async function POST(request: NextRequest) {
  const secret = process.env.MONITORING_CRON_SECRET?.trim();
  if (!secret) {
    return NextResponse.json(
      {
        error: "Scheduled monitoring is not configured.",
        required: ["MONITORING_CRON_SECRET"],
        detail: "Set MONITORING_CRON_SECRET as a Worker secret and as the repository secret used by .github/workflows/monitor.yml.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ") || !sameSecret(header.slice(7), secret)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const credentials = readCentralCredentials();
  if (!credentials.github.token) {
    return NextResponse.json(
      {
        error: "Scheduled monitoring needs the central GitHub credential.",
        required: ["SENTINEL_GITHUB_TOKEN"],
        detail: "A scheduled run has no user session, so it cannot fall back to a personal GitHub login.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const outcome = await discoverInfrastructure({ trigger: "scheduled", fresh: true });
    const states = Object.fromEntries(outcome.discovery.connections.map((connection) => [connection.provider, connection.state]));
    return NextResponse.json(
      {
        ranAt: new Date().toISOString(),
        trigger: "scheduled",
        connections: states,
        repositories: outcome.repositories.length,
        resources: outcome.discovery.resources.length,
        links: outcome.discovery.links.filter((entry) => entry.link.confidence === "confirmed").length,
        suggestions: outcome.discovery.links.filter((entry) => entry.link.confidence === "suggested").length,
        unmatched: outcome.discovery.unmatched.length,
        warnings: outcome.discovery.warnings,
        persistence: outcome.persistence,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Scheduled monitoring failed." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export function GET() {
  return NextResponse.json(
    { error: "Use POST with the monitoring bearer token. This endpoint is called by .github/workflows/monitor.yml." },
    { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } },
  );
}
