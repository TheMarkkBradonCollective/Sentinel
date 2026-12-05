import { NextRequest, NextResponse } from "next/server";
import { readSession } from "@/lib/session";
import { deleteManualMapping, listManualMappings, upsertManualMapping, type ManualMappingInput } from "@/lib/application/store";

export const dynamic = "force-dynamic";

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PROVIDERS = new Set<ManualMappingInput["provider"]>(["github", "neon", "cloudflare"]);
const RESOURCE_TYPES = new Set(["project", "branch", "database", "worker", "pages", "r2", "durable_object"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function storeFailure(message: string, reason: string): NextResponse {
  if (reason === "not_configured") {
    return NextResponse.json(
      {
        error: "Manual mappings need a database.",
        detail: message,
        required: ["DATABASE_URL"],
      },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return NextResponse.json({ error: message }, { status: 500, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET() {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: "Connect GitHub first." }, { status: 401 });
  const mappings = await listManualMappings();
  return NextResponse.json({ mappings }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: NextRequest) {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: "Connect GitHub first." }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Send a JSON body." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Send a JSON object." }, { status: 400 });
  }
  const record = body as Record<string, unknown>;

  const repositoryFullName = text(record.repositoryFullName, 200);
  const providerRaw = text(record.provider, 32);
  const resourceType = text(record.resourceType, 40);
  const resourceId = text(record.resourceId, 300);
  const resourceName = text(record.resourceName, 300);
  const evidence = text(record.evidence, 500);

  if (!repositoryFullName || !REPOSITORY.test(repositoryFullName)) {
    return NextResponse.json({ error: "repositoryFullName must look like owner/repository." }, { status: 400 });
  }
  if (!providerRaw || !PROVIDERS.has(providerRaw as ManualMappingInput["provider"])) {
    return NextResponse.json({ error: "provider must be one of github, neon or cloudflare." }, { status: 400 });
  }
  if (!resourceType || !RESOURCE_TYPES.has(resourceType)) {
    return NextResponse.json(
      { error: "resourceType must be one of project, branch, database, worker, pages, r2 or durable_object." },
      { status: 400 },
    );
  }
  if (!resourceId) return NextResponse.json({ error: "resourceId is required." }, { status: 400 });
  if (!resourceName) return NextResponse.json({ error: "resourceName is required." }, { status: 400 });

  const result = await upsertManualMapping({
    repositoryFullName,
    provider: providerRaw as ManualMappingInput["provider"],
    resourceType,
    resourceId,
    resourceName,
    evidence,
  });
  if (!result.ok) return storeFailure(result.message, result.reason);
  return NextResponse.json(
    { mapping: { id: result.data.id }, saved: true },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function DELETE(request: NextRequest) {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: "Connect GitHub first." }, { status: 401 });
  const id = request.nextUrl.searchParams.get("id")?.trim() ?? "";
  if (!UUID.test(id)) return NextResponse.json({ error: "A valid mapping id is required." }, { status: 400 });

  const result = await deleteManualMapping(id);
  if (!result.ok) return storeFailure(result.message, result.reason);
  return NextResponse.json(
    { deleted: result.data.deleted },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
