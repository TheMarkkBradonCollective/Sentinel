import { queryRows } from "@/lib/db/client";

export const dynamic = "force-dynamic";

type MetricsRow = Record<string, unknown> & {
  registered_users: string | number;
  active_users: string | number;
  new_registrations: string | number;
  dau: string | number;
  wau: string | number;
  mau: string | number;
};

function json(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });
}

function equalSecret(actual: string, expected: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(actual);
  const right = encoder.encode(expected);
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

function count(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("Database returned an invalid aggregate count.");
  }
  return parsed;
}

/**
 * Sentinel's own aggregate metrics endpoint.
 *
 * It reports connected GitHub accounts, not website visitors. "Active" is
 * defined using github_accounts.last_seen_at, which is refreshed when the
 * account is synchronized. Sentinel does not currently track guest accounts
 * or concurrent browser sessions, so those fields are intentionally omitted.
 */
export async function GET(request: Request): Promise<Response> {
  const expected = process.env.SENTINEL_METRICS_TOKEN?.trim();
  if (!expected) {
    return json({ error: "not_configured", detail: "SENTINEL_METRICS_TOKEN is not set." }, 503);
  }

  const authorization = request.headers.get("authorization") ?? "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!supplied) return json({ error: "unauthorized" }, 401);
  if (!equalSecret(supplied, expected)) return json({ error: "forbidden" }, 403);

  try {
    const rows = await queryRows<MetricsRow>(
      `SELECT
        count(*)::bigint AS registered_users,
        count(*) FILTER (WHERE last_seen_at >= now() - interval '30 days')::bigint AS active_users,
        count(*) FILTER (WHERE connected_at >= now() - interval '24 hours')::bigint AS new_registrations,
        count(*) FILTER (WHERE last_seen_at >= now() - interval '1 day')::bigint AS dau,
        count(*) FILTER (WHERE last_seen_at >= now() - interval '7 days')::bigint AS wau,
        count(*) FILTER (WHERE last_seen_at >= now() - interval '30 days')::bigint AS mau
      FROM github_accounts`,
    );

    if (!rows) {
      return json({ error: "database_unavailable", detail: "Sentinel's Neon database is not configured." }, 503);
    }

    const row = rows[0];
    if (!row) return json({ error: "metrics_unavailable" }, 503);

    return json({
      registeredUsers: count(row.registered_users),
      activeUsers: count(row.active_users),
      newRegistrations: count(row.new_registrations),
      dau: count(row.dau),
      wau: count(row.wau),
      mau: count(row.mau),
      generatedAt: new Date().toISOString(),
      definitions: "Registered = connected GitHub accounts. Active/DAU/WAU/MAU = accounts whose last_seen_at was refreshed within the stated window. New registrations = accounts first connected within the last 24 hours. Sentinel does not currently track guest accounts or concurrent active sessions.",
    });
  } catch {
    return json({ error: "metrics_query_failed", detail: "Sentinel could not read its aggregate account metrics." }, 503);
  }
}
