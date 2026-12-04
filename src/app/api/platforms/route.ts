import { NextRequest, NextResponse } from "next/server";
import { collectAll, summarizePlatforms } from "@/lib/platforms/collect";
import { saveProjects } from "@/lib/platforms/store";
import { readSession } from "@/lib/session";
import { getRepositories } from "@/lib/github";
import { discoverInfrastructure } from "@/lib/integrations/discover";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: "Connect GitHub first." }, { status: 401 });
  const fresh = request.nextUrl.searchParams.get("fresh") === "1";
  try {
    const outcome = await discoverInfrastructure({ session, trigger: "dashboard", fresh });
    const repositories = outcome.repositories.length > 0 ? outcome.repositories : await getRepositories(session);
    const projects = await collectAll(session, repositories, { fresh, discovery: outcome.discovery });
    const persistence = await saveProjects(
      session,
      projects.map((project) => {
        const match = repositories.find((repo) => repo.full_name === project.fullName);
        return { project, githubId: match?.id ?? 0 };
      }).filter((item) => item.githubId > 0),
    );
    return NextResponse.json(
      {
        projects,
        summary: summarizePlatforms(projects),
        capturedAt: new Date().toISOString(),
        persistence: persistence.ok
          ? { ok: true }
          : { ok: false, reason: persistence.reason, message: persistence.message },
        infrastructure: {
          connections: outcome.discovery.connections,
          unmatched: outcome.discovery.unmatched,
          warnings: outcome.discovery.warnings,
          persistence: outcome.persistence,
        },
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unable to scan repositories." },
      { status: 502, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
