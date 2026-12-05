import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";

export async function GET(request: NextRequest) {
  // Cloudflare Worker secrets are runtime bindings. Read them from the
  // OpenNext request context instead of assuming process.env is populated.
  let workerEnv: { GITHUB_CLIENT_ID?: string } = {};
  try {
    workerEnv = getCloudflareContext().env as typeof workerEnv;
  } catch {
    // Keep local Next.js development compatible with .env files.
  }
  const clientId = (workerEnv.GITHUB_CLIENT_ID ?? process.env.GITHUB_CLIENT_ID)?.trim();
  const placeholders = /^(unconfigured|placeholder|changeme|your_client_id|todo)$/i;
  if (!clientId || placeholders.test(clientId)) {
    return NextResponse.redirect(new URL("/?error=github_not_configured", request.url));
  }

  const state = crypto.randomUUID();
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", new URL("/api/auth/callback", request.url).toString());
  url.searchParams.set("scope", "read:user user:email repo");
  url.searchParams.set("state", state);
  const response = NextResponse.redirect(url);
  response.cookies.set("sentinel_oauth_state", state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  return response;
}
