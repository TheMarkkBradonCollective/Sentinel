import { NextRequest, NextResponse } from "next/server";
import { collectProject } from "@/lib/platforms/collect";
import { saveProjectIntelligence } from "@/lib/platforms/store";
import { getRepositories } from "@/lib/github";
import { readSession } from "@/lib/session";
import { discoverInfrastructure } from "@/lib/integrations/discover";
import { collectApplication } from "@/lib/application/collect";

export const dynamic = "force-dynamic";

function valid(value: string): boolean {
  return /^[A-Za-z0-9_.-]{1,100}$/.test(value);
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ owner: string; repo: string }> }) {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: "Connect GitHub first." }, { status: 401 });
  const { owner, repo } = await params;
  if (!valid(owner) || !valid(repo)) return NextResponse.json({ error: "Invalid repository name." }, { status: 400 });
  const fresh = request.nextUrl.searchParams.get("fresh") === "1";
  try {
    const outcome = await discoverInfrastructure({ session, trigger: "dashboard", fresh });
    const repositories = outcome.repositories.length > 0 ? outcome.repositories : await getRepositories(session);
    const match = repositories.find((item) => item.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase());
    if (!match) return NextResponse.json({ error: "Repository is not visible to this GitHub account." }, { status: 404 });
    const project = await collectProject(session, match, { deep: true, fresh, discovery: outcome.discovery });
    const persistence = await saveProjectIntelligence(session, project, match.id);

    let application = null;
    let applicationError: string | null = null;
    try {
      application = await collectApplication({ session, repo: match, project, discovery: outcome.discovery });
    } catch (error) {
      applicationError = error instanceof Error ? error.message : "Application intelligence could not be collected.";
    }

    return NextResponse.json(
      {
        project,
        application,
        applicationError,
        persistence: persistence.ok ? { ok: true } : { ok: false, reason: persistence.reason, message: persistence.message },
        infrastructure: { persistence: outcome.persistence, warnings: outcome.discovery.warnings },
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unable to read project intelligence." },
      { status: 502 },
    );
  }
}
