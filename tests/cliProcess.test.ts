import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { fixtureEnvironment } from "./fixtureEnvironment.mjs";

const entry = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
async function run(args: string[], endpoint: string, apiKey = "") {
  const home = await mkdtemp(join(tmpdir(), "hiq-editor-cli-fixture-"));
  try {
    const child = spawn(process.execPath, ["--import", "tsx", entry, ...args], {
      env: { ...fixtureEnvironment(endpoint, home), HIQ_EDITOR_API_KEY: apiKey },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject); child.once("close", resolve);
    });
    return { code, stdout: stdout.trim(), stderr: stderr.trim() };
  } finally { await rm(home, { recursive: true, force: true }); }
}
async function fixture(handler: (request: IncomingMessage, response: ServerResponse) => void,
  work: (endpoint: string) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    await work(`http://127.0.0.1:${address.port}`);
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}
function json(response: ServerResponse, body: unknown, status = 200) {
  response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body));
}

test("doctor preserves authentication and contract failures instead of reporting transport", async () => {
  for (const rejection of [401, 403]) {
    await fixture((_request, response) => json(response, { code: rejection }, rejection), async (endpoint) => {
      const result = await run(["doctor", "--json"], endpoint);
      assert.equal(result.code, 2); assert.equal(result.stderr, "");
      const report = JSON.parse(result.stdout);
      assert.equal(report.ok, false); assert.equal(report.kind, "config");
    });
  }
  await fixture((request, response) => request.url?.includes("/sso/")
    ? json(response, { code: 200, data: { user: { id: "synthetic-user" } } })
    : json(response, { success: true, code: 200, data: [{ id: "old-shape", name: "Old DTO" }] }), async (endpoint) => {
    const result = await run(["doctor", "--json"], endpoint);
    assert.equal(result.code, 4); const report = JSON.parse(result.stdout);
    assert.equal(report.kind, "upstream"); assert.equal(report.code, "datasource_contract_mismatch");
  });
});

test("doctor transport failure is exit 5; a valid empty datasource list is success", async () => {
  await fixture((request) => request.socket.destroy(), async (endpoint) => {
    const result = await run(["doctor", "--json"], endpoint);
    assert.equal(result.code, 5); assert.equal(JSON.parse(result.stdout).kind, "transport");
  });
  await fixture((request, response) => request.url?.includes("/sso/")
    ? json(response, { code: 200, data: { user: { id: "synthetic-user" } } })
    : json(response, { success: true, code: 200, data: [] }), async (endpoint) => {
    const result = await run(["doctor", "--json"], endpoint);
    assert.equal(result.code, 0); assert.equal(JSON.parse(result.stdout).datasources, 0);
  });
});

test("credential conflicts produce a structured error before any request; metadata is independent of credentials", async () => {
  let requests = 0;
  await fixture((_request, response) => { requests++; json(response, {}, 500); }, async (endpoint) => {
    const conflict = "synthetic-key";
    const result = await run(["datasources-list", "--json"], endpoint, conflict);
    assert.equal(result.code, 2); assert.equal(result.stdout, "");
    assert.equal(JSON.parse(result.stderr).kind, "config");
    assert.equal(result.stderr.includes("synthetic"), false);
    const metadata = await run(["list", "--json"], endpoint, conflict);
    assert.equal(metadata.code, 0); assert.equal(JSON.parse(metadata.stdout).length, 19);
    assert.equal(requests, 0);
  });
});

test("offline doctor refuses a source checkout as a complete bundle and never requests authentication", async () => {
  let requests = 0;
  await fixture((_request, response) => { requests++; json(response, {}, 500); }, async (endpoint) => {
    const result = await run(["doctor", "--offline", "--json"], endpoint, "synthetic-key");
    assert.equal(result.code, 2);
    assert.equal(result.stdout, "");
    assert.equal(JSON.parse(result.stderr).code, "INVALID_BUNDLE");
    assert.equal(requests, 0);
  });
});

test("skill install selects the host or accepts a destination", async t => {
  const dest = await mkdtemp(join(tmpdir(), "tinker-skills-"));
  t.after(() => rm(dest, { recursive: true, force: true }));
  const install = async (...args: string[]) => {
    const result = await run(["skill", "install", ...args, "--json"], "http://127.0.0.1:12345");
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.ok((await install()).path.endsWith(join(".agents", "skills", "tinker", "SKILL.md")));
  assert.equal((await install(dest)).path, join(dest, "tinker", "SKILL.md"));
  assert.equal((await install("--directory", dest)).replayed, true);
});
