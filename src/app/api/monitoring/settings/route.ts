import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_SETTINGS, readMonitoringSettings, writeMonitoringSettings } from "@/lib/platforms/store";
import { readSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: "Connect GitHub first." }, { status: 401 });
  const settings = await readMonitoringSettings(session);
  return NextResponse.json(settings, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: NextRequest) {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: "Connect GitHub first." }, { status: 401 });
  const origin = request.headers.get("origin");
  let sameOrigin = false;
  try {
    sameOrigin = Boolean(origin) && new URL(origin as string).host === request.nextUrl.host;
  } catch {
    sameOrigin = false;
  }
  if (!sameOrigin) {
    return NextResponse.json({ error: "Request origin check failed." }, { status: 403 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const interval = Number(body.intervalMinutes);
  const settings = {
    intervalMinutes: Number.isFinite(interval) ? interval : DEFAULT_SETTINGS.intervalMinutes,
    notificationsEnabled: body.notificationsEnabled !== false,
    notifyCritical: body.notifyCritical !== false,
    notifyHigh: body.notifyHigh !== false,
    notifyPlanChanges: body.notifyPlanChanges !== false,
    notifyDeployments: body.notifyDeployments !== false,
  };
  const saved = await writeMonitoringSettings(session, settings);
  if (!saved.ok) {
    return NextResponse.json(
      { error: saved.message, reason: saved.reason, settings },
      { status: saved.reason === "not_configured" ? 503 : 500 },
    );
  }
  return NextResponse.json({ ok: true, settings: saved.data }, { headers: { "Cache-Control": "private, no-store" } });
}
