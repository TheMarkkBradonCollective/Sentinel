import { NextRequest, NextResponse } from "next/server";
import { readSession } from "@/lib/session";

/**
 * Serves real repository artwork through the signed-in session so private-repo
 * logos never need a public URL and the GitHub token stays server-side.
 */

const CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
};

const MAX_BYTES = 4_000_000;

function fail(message: string, status: number) {
  return new NextResponse(message, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET(request: NextRequest, context: { params: Promise<{ owner: string; repo: string }> }) {
  const session = await readSession();
  if (!session) return fail("Connect GitHub first.", 401);

  const { owner, repo } = await context.params;
  const path = request.nextUrl.searchParams.get("path") ?? "";
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  if (!path || path.startsWith("/") || path.includes("..") || !CONTENT_TYPES[extension]) {
    return fail("Unsupported artwork path.", 400);
  }

  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const response = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
    {
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        Accept: "application/vnd.github.raw",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Sentinel-Command-Center",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    },
  );

  if (!response.ok) return fail("Artwork is not available for this repository.", response.status === 404 ? 404 : 502);

  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) return fail("Artwork is too large to display.", 413);

  const body = await response.arrayBuffer();
  if (body.byteLength > MAX_BYTES) return fail("Artwork is too large to display.", 413);

  return new NextResponse(body, {
    headers: {
      "Content-Type": CONTENT_TYPES[extension],
      "Content-Length": String(body.byteLength),
      "Cache-Control": "private, max-age=600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}
