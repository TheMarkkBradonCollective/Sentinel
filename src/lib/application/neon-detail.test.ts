import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyNeonFailure,
  collectDatabase,
  extractBranchEndpoints,
  isSchemaOperation,
  mapOperationStatus,
  pickWriteEndpoint,
} from "@/lib/application/neon-detail";
import type { CentralCredentials } from "@/lib/integrations/credentials";

const credentials: CentralCredentials = {
  github: { token: null, organization: "TheMarkkBradonCollective" },
  neon: { apiKey: "neon-key" },
  cloudflare: { apiToken: null, accountId: null },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("Neon failure statuses map to distinct capability states", () => {
  assert.equal(classifyNeonFailure(401), "permission_denied");
  assert.equal(classifyNeonFailure(403), "permission_denied");
  assert.equal(classifyNeonFailure(404), "unavailable");
  assert.equal(classifyNeonFailure(429), "failed");
  assert.equal(classifyNeonFailure(0), "failed");
  assert.equal(classifyNeonFailure(500), "failed");
});

test("a read-write endpoint with a host wins over other endpoints", () => {
  const chosen = pickWriteEndpoint([
    { type: "read_only", host: "read.example" },
    { type: "read_write", host: "" },
    { type: "read_write", host: "write.example" },
  ]);
  assert.equal(chosen?.host, "write.example");
  assert.equal(pickWriteEndpoint([{ type: "read_only", host: "read.example" }]), null);
});

test("branch endpoints are grouped per branch and keep the preferred one", () => {
  const grouped = extractBranchEndpoints([
    { branch_id: "br-1", type: "read_only", host: "ro.example", current_state: "active" },
    { branch_id: "br-1", type: "read_write", host: "rw.example", current_state: "idle", autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 2 },
    { branch_id: "br-2", type: "read_write", host: "rw2.example", current_state: "suspended" },
  ]);
  assert.equal(grouped.length, 2);
  const first = grouped.find((entry) => entry.branchId === "br-1");
  assert.equal(first?.host, "rw.example");
  assert.equal(first?.state, "idle");
  assert.equal(first?.maxCu, 2);
});

test("Neon operations are classified without inventing a status", () => {
  assert.equal(mapOperationStatus({ status: "failed" }), "failed");
  assert.equal(mapOperationStatus({ status: "finished" }), "success");
  assert.equal(mapOperationStatus({ status: "running" }), "running");
  assert.equal(mapOperationStatus({ status: "scheduled" }), "running");
  assert.equal(mapOperationStatus({ status: "mystery" }), "unknown");
  assert.equal(mapOperationStatus({ status: "finished", error: "boom" }), "failed");
  assert.equal(isSchemaOperation("create_branch"), false);
  assert.equal(isSchemaOperation("apply_schema_migration"), true);
  assert.equal(isSchemaOperation("create_table"), true);
  assert.equal(isSchemaOperation(undefined), false);
});

test("without a Neon key every metric is unavailable, never available", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("fetch must not run without a credential");
  }) as typeof fetch;
  try {
    const result = await collectDatabase({
      credentials: { ...credentials, neon: { apiKey: null } },
      projectId: "p",
      projectName: null,
      database: null,
      repositoryMigrations: [],
    });
    assert.equal(result.state, "unavailable");
    assert.match(result.detail, /NEON_API_KEY/);
    assert.equal(result.project, null);
    for (const metric of [result.compute, result.storageBytes, result.connections, result.computeUtilization, result.queryPerformance, result.slowQueries, result.errors, result.schemaChanges, result.migrations, result.backups]) {
      assert.notEqual(metric.state, "available");
      assert.equal(metric.value, null);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("an application with no linked project is not instrumented, not healthy", async () => {
  const result = await collectDatabase({
    credentials,
    projectId: null,
    projectName: null,
    database: null,
    repositoryMigrations: [],
  });
  assert.equal(result.state, "not_instrumented");
  assert.match(result.requirement ?? "", /sentinel\.json/);
});

test("a rejected API key is permission_denied and reports the HTTP status", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => json({ message: "unauthorized" }, 401)) as typeof fetch;
  try {
    const result = await collectDatabase({
      credentials,
      projectId: "proj-1",
      projectName: null,
      database: null,
      repositoryMigrations: [],
    });
    assert.equal(result.state, "permission_denied");
    assert.match(result.detail, /401/);
    assert.equal(result.project, null);
  } finally {
    globalThis.fetch = original;
  }
});

test("a successful read reports only real Neon values and keeps unsupported metrics unavailable", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/projects/proj-1")) {
      return json({
        project: {
          id: "proj-1",
          name: "loftlife",
          region_id: "aws-eu-central-1",
          pg_version: 17,
          created_at: "2026-01-02T03:04:05Z",
          synthetic_storage_size: 734003200,
          history_retention_seconds: 604800,
          restore_window_seconds: 86400,
        },
      });
    }
    if (url.endsWith("/projects/proj-1/branches")) {
      return json({ branches: [{ id: "br-1", name: "main", default: true, created_at: "2026-01-02T03:04:05Z" }] });
    }
    if (url.endsWith("/branches/br-1/endpoints")) {
      return json({ endpoints: [{ id: "ep-1", branch_id: "br-1", type: "read_write", host: "ep-1.eu.neon.tech", current_state: "active", autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 4, suspend_timeout_seconds: 300 }] });
    }
    if (url.endsWith("/branches/br-1/databases")) {
      return json({ databases: [{ name: "neondb", branch_id: "br-1" }] });
    }
    if (url.includes("/operations")) {
      return json({
        operations: [
          { id: "op-1", action: "apply_schema_migration", status: "finished", created_at: "2026-02-01T00:00:00Z" },
          { id: "op-2", action: "start_compute", status: "failed", error: "quota exceeded", updated_at: "2026-02-02T00:00:00Z" },
        ],
      });
    }
    return json({ message: "not found" }, 404);
  }) as typeof fetch;
  try {
    const result = await collectDatabase({
      credentials,
      projectId: "proj-1",
      projectName: null,
      database: null,
      repositoryMigrations: ["db/migrations/0001_init.sql", "db/migrations/0002_more.sql"],
    });
    assert.equal(result.state, "available");
    assert.equal(result.project?.name, "loftlife");
    assert.equal(result.project?.pgVersion, 17);
    assert.equal(result.database, "neondb");
    assert.equal(result.storageBytes.state, "available");
    assert.equal(result.storageBytes.value, 734003200);
    assert.equal(result.compute.value?.state, "active");
    assert.equal(result.compute.value?.maxCu, 4);
    assert.equal(result.branches.length, 1);
    assert.equal(result.errors.value?.length, 1);
    assert.equal(result.errors.value?.[0]?.action, "start_compute");
    assert.equal(result.schemaChanges.value?.[0]?.action, "apply_schema_migration");
    assert.deepEqual(result.migrations.value, {
      repositoryMigrations: ["0001_init.sql", "0002_more.sql"],
      appliedInDatabase: null,
    });
    assert.equal(result.backups.value?.historyWindowSeconds, 604800);
    assert.equal(result.backups.value?.restoreWindowSeconds, 86400);
    // Neon does not expose these; they must stay unavailable even on a successful read.
    for (const metric of [result.connections, result.computeUtilization, result.queryPerformance, result.slowQueries]) {
      assert.equal(metric.state, "unavailable");
      assert.equal(metric.value, null);
      assert.ok(metric.requirement);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("a project name resolves through the project list instead of being guessed", async () => {
  const original = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    if (url.endsWith("/projects?limit=100")) {
      return json({ projects: [{ id: "proj-9", name: "Guardr" }] });
    }
    if (url.endsWith("/projects/proj-9")) return json({ project: { id: "proj-9", name: "Guardr" } });
    if (url.endsWith("/projects/proj-9/branches")) return json({ branches: [] });
    if (url.includes("/operations")) return json({ operations: [] });
    return json({}, 404);
  }) as typeof fetch;
  try {
    const result = await collectDatabase({
      credentials,
      projectId: null,
      projectName: "guardr",
      database: null,
      repositoryMigrations: [],
    });
    assert.equal(result.state, "available");
    assert.equal(result.project?.id, "proj-9");
    assert.ok(seen.some((url) => url.endsWith("/projects?limit=100")));
  } finally {
    globalThis.fetch = original;
  }
});
