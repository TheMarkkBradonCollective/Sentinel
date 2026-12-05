import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUptime,
  checkWebsite,
  classify,
  collectWebsite,
  detectAndroid,
  detectFramework,
  detectPwa,
} from "@/lib/application/website";
import type { WebsiteCheck } from "@/lib/application/types";

function responseWith(status: number): Response {
  return new Response(null, { status });
}

test("HTTP classification: up, degraded for 4xx and slow 2xx, down for 5xx and network errors", async () => {
  const fast = await checkWebsite("https://example.com", async () => responseWith(204), () => 0);
  assert.equal(fast.state, "up");
  assert.equal(fast.httpStatus, 204);

  const notFound = await checkWebsite("https://example.com", async () => responseWith(404), () => 0);
  assert.equal(notFound.state, "degraded");

  const slow = await checkWebsite("https://example.com", async () => responseWith(200), (() => {
    let now = 0;
    return () => {
      now += 3000;
      return now;
    };
  })());
  assert.equal(slow.state, "degraded");
  assert.equal(slow.responseMs, 3000);

  const failing = await checkWebsite("https://example.com", async () => responseWith(503), () => 0);
  assert.equal(failing.state, "down");

  const unreachable = await checkWebsite("https://example.com", async () => {
    throw new Error("getaddrinfo ENOTFOUND");
  }, () => 0);
  assert.equal(unreachable.state, "down");
  assert.match(unreachable.error ?? "", /ENOTFOUND/);
  assert.equal(unreachable.httpStatus, null);

  const invalid = await checkWebsite("not a url", async () => responseWith(200), () => 0);
  assert.equal(invalid.state, "unverified");
});

test("a request is actually followed with redirects and a timeout", async () => {
  const seen: { url?: string; init?: RequestInit } = {};
  await checkWebsite("example.com", async (input, init) => {
    seen.url = String(input);
    seen.init = init;
    return responseWith(200);
  }, () => 0);
  assert.equal(seen.url, "https://example.com/");
  assert.equal(seen.init?.redirect, "follow");
  assert.equal(seen.init?.cache, "no-store");
  assert.ok(seen.init?.signal);
});

test("uptime windows count only checks inside each window", () => {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const hoursAgo = (hours: number): string => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const history: WebsiteCheck[] = [
    { at: hoursAgo(1), ok: true, httpStatus: 200, responseMs: 90, error: null },
    { at: hoursAgo(2), ok: false, httpStatus: 500, responseMs: 120, error: null },
    { at: hoursAgo(1), ok: true, httpStatus: 200, responseMs: 90, error: null },
    { at: hoursAgo(48), ok: true, httpStatus: 200, responseMs: 90, error: null },
    { at: hoursAgo(24 * 20), ok: false, httpStatus: null, responseMs: null, error: "timeout" },
  ];
  const windows = buildUptime(history, now);
  const day = windows.find((entry) => entry.window === "24h");
  const week = windows.find((entry) => entry.window === "7d");
  const month = windows.find((entry) => entry.window === "30d");
  assert.equal(day?.checks, 3);
  assert.equal(day?.up, 2);
  assert.equal(day?.percent, 66.7);
  assert.equal(week?.checks, 4);
  assert.equal(month?.checks, 5);
  assert.equal(buildUptime([], now)[0].percent, null);
});

test("classify uses the latest check and the recent failure rate", () => {
  assert.equal(classify([]), "unverified");
  const ok = (at: string): WebsiteCheck => ({ at, ok: true, httpStatus: 200, responseMs: 50, error: null });
  const bad = (at: string): WebsiteCheck => ({ at, ok: false, httpStatus: 500, responseMs: 50, error: null });
  assert.equal(classify([ok("2026-12-05T10:00:00Z")]), "up");
  assert.equal(classify([ok("2026-12-05T09:00:00Z"), bad("2026-12-05T10:00:00Z")]), "down");
  assert.equal(classify([bad("a"), bad("b"), ok("c"), ok("d")]), "degraded");
});

test("framework detection reads declared versions without resolving them", () => {
  assert.deepEqual(
    detectFramework({ "package.json": JSON.stringify({ dependencies: { next: "^15.5.6", react: "19.1.1" } }) }),
    { name: "Next.js", version: "^15.5.6" },
  );
  assert.deepEqual(
    detectFramework({ "package.json": JSON.stringify({ devDependencies: { vue: "~3.5.0" } }) }),
    { name: "Vue", version: "~3.5.0" },
  );
  assert.equal(detectFramework({ "package.json": "{not json" }), null);
  assert.equal(detectFramework({ "package.json": JSON.stringify({ dependencies: { left: "1" } }) }), null);
});

test("PWA detection uses real manifest and service-worker paths", () => {
  assert.deepEqual(detectPwa(["public/manifest.webmanifest", "public/sw.js"], {}), { manifest: true, serviceWorker: true });
  assert.deepEqual(detectPwa(["src/app/manifest.ts"], { "package.json": JSON.stringify({ dependencies: {} }) }), { manifest: true, serviceWorker: false });
  assert.deepEqual(
    detectPwa([], { "package.json": JSON.stringify({ dependencies: { "next-pwa": "5.6.0" } }) }),
    { manifest: false, serviceWorker: true },
  );
  assert.deepEqual(detectPwa([], {}), { manifest: false, serviceWorker: false });
});

test("android detection reads applicationId and prefers a release with an APK asset", () => {
  const detected = detectAndroid({
    treePaths: ["android/app/build.gradle"],
    buildGradle: 'android {\n defaultConfig {\n applicationId "com.markk.loftlife"\n }\n}',
    releases: [
      { tag_name: "v2.0.0", name: "Source release", published_at: "2026-12-01T00:00:00Z", html_url: "https://example.com/v2", assets: [{ name: "source.zip" }] },
      { tag_name: "v1.4.0", name: "APK", published_at: "2026-11-01T00:00:00Z", html_url: "https://example.com/v1", assets: [{ name: "app-release.apk" }, { name: "notes.txt" }] },
    ],
  });
  assert.equal(detected?.applicationId, "com.markk.loftlife");
  assert.equal(detected?.latestTag, "v1.4.0");
  assert.equal(detected?.assetCount, 2);
  assert.equal(detectAndroid({ treePaths: ["src/index.ts"], buildGradle: null, releases: [] }), null);
});

test("collectWebsite reports missing website instrumentation instead of a fake status", async () => {
  const result = await collectWebsite({
    url: null,
    apiHealthUrl: null,
    history: [],
    deployment: null,
    version: null,
    domain: {
      host: null,
      dns: { state: "unavailable", detail: "no zone", value: null },
      ssl: { state: "unavailable", detail: "no zone", value: null },
    },
    framework: { name: "Next.js", version: "15.5.6" },
    environment: "production",
    pwa: { manifest: true, serviceWorker: true },
    android: null,
  });
  assert.equal(result.state, "unverified");
  assert.equal(result.check.state, "not_instrumented");
  assert.match(result.check.requirement ?? "", /sentinel\.json/);
  assert.equal(result.version.state, "not_instrumented");
  assert.equal(result.android.state, "not_instrumented");
  assert.equal(result.uptime[0].percent, null);
});

test("collectWebsite performs a real check and keeps prior history for uptime", async () => {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const history: WebsiteCheck[] = [{ at: "2026-12-05T11:00:00.000Z", ok: true, httpStatus: 200, responseMs: 80, error: null }];
  const result = await collectWebsite({
    url: "https://loftlife.example",
    apiHealthUrl: null,
    history,
    deployment: { environment: "production", id: "dep-1", url: "https://loftlife.example", at: "2026-12-05T10:00:00.000Z" },
    version: "1.8.0",
    domain: {
      host: "loftlife.example",
      dns: { state: "available", detail: "1 record", value: [{ type: "A", name: "loftlife.example", content: "1.2.3.4", proxied: true }] },
      ssl: { state: "available", detail: "valid", value: { mode: "full", issuer: "Google Trust Services", expiresAt: "2027-01-01T00:00:00Z", daysRemaining: 27 } },
    },
    framework: null,
    environment: "production",
    pwa: null,
    android: null,
    now,
    fetchImpl: async () => new Response(null, { status: 200 }),
    clock: () => 0,
  });
  assert.equal(result.state, "up");
  assert.equal(result.httpStatus, 200);
  assert.equal(result.history.length, 2);
  assert.equal(result.uptime.find((entry) => entry.window === "24h")?.checks, 2);
  assert.equal(result.version.value, "1.8.0");
  assert.equal(result.deployment?.id, "dep-1");
  assert.equal(result.framework.state, "unavailable");
});
