import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { fixtureEndpoints, fixtureEnvironment } from "./fixtureEnvironment.mjs";

const execute = promisify(execFile);
const poison = {
  PATH: "/usr/bin:/bin",
  PROCESSOR_ARCHITECTURE: "AMD64",
  HOME: "/parent-home-must-not-be-read",
  USERPROFILE: "/parent-home-must-not-be-read",
  XDG_CONFIG_HOME: "/parent-config-must-not-be-read",
  HIQ_EDITOR_TOKEN: "parent-token-must-not-be-used",
  HIQ_EDITOR_API_KEY: "parent-key-must-not-be-used",
  HIQ_EDITOR_API_URL: "https://parent.invalid/api/dataset",
  HIQ_EDITOR_SSO_USER_INFO_URL: "https://parent.invalid/api/sso/user/info/current",
  HIQ_EDITOR_OAUTH_URL: "https://parent.invalid/api/cortex/oauth",
  HTTPS_PROXY: "http://parent.invalid:8080",
  HTTP_PROXY: "http://parent.invalid:8080",
  NODE_OPTIONS: "--require=/parent-injection-must-not-be-loaded",
  ANTHROPIC_API_KEY: "parent-model-key-must-not-be-used",
  AWS_ACCESS_KEY_ID: "parent-cloud-key-must-not-be-used",
};

test("npm test launches the suite with isolated endpoints, credentials and home", () => {
  assert.ok(process.env.HIQ_EDITOR_TOKEN === "synthetic-token", "suite credential must be synthetic");
  assert.ok(process.env.HIQ_EDITOR_API_KEY === "", "suite must not inherit an API key");
  assert.ok(process.env.HIQ_EDITOR_API_URL === "http://127.0.0.1:1/api/dataset", "suite API must be loopback");
  assert.ok(process.env.HIQ_EDITOR_SSO_USER_INFO_URL === "http://127.0.0.1:1/api/sso/user/info/current", "suite SSO must be loopback");
  assert.ok(process.env.HIQ_EDITOR_OAUTH_URL === "http://127.0.0.1:1/api/cortex/oauth", "suite OAuth must be loopback");
  assert.ok(process.env.HOME && process.env.HOME === process.env.TMPDIR, "suite home must be disposable");
  assert.ok(process.env.USERPROFILE === process.env.HOME);
  assert.ok(process.env.XDG_CONFIG_HOME === join(process.env.HOME!, ".config"));
  for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "NODE_OPTIONS", "ANTHROPIC_API_KEY", "AWS_ACCESS_KEY_ID"])
    assert.ok(process.env[name] === undefined, `suite must discard ${name}`);
});

test("fixture child discards ambient endpoints, credentials, proxies, injection and user home", async () => {
  const home = await mkdtemp(join(tmpdir(), "editor-environment-"));
  try {
    const before = { ...poison };
    const env = fixtureEnvironment("http://127.0.0.1:1", home, poison);
    assert.equal(env.PROCESSOR_ARCHITECTURE, poison.PROCESSOR_ARCHITECTURE);
    assert.deepEqual(poison, before);
    const result = await execute(process.execPath, ["--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { join } from "node:path";
      const env = process.env;
      assert.equal(env.HIQ_EDITOR_TOKEN, "synthetic-token");
      assert.equal(env.HIQ_EDITOR_API_KEY, "");
      assert.equal(env.HIQ_EDITOR_API_URL, "http://127.0.0.1:1/api/dataset");
      assert.equal(env.HIQ_EDITOR_SSO_USER_INFO_URL, "http://127.0.0.1:1/api/sso/user/info/current");
      assert.equal(env.HIQ_EDITOR_OAUTH_URL, "http://127.0.0.1:1/api/cortex/oauth");
      assert.equal(env.HOME, process.argv[1]);
      assert.equal(env.USERPROFILE, env.HOME);
      assert.equal(env.XDG_CONFIG_HOME, join(env.HOME, ".config"));
      for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "NODE_OPTIONS", "ANTHROPIC_API_KEY", "AWS_ACCESS_KEY_ID"])
        assert.equal(env[name], undefined);
      console.log("isolated fixture child passed");
    `, home], { env });
    assert.equal(result.stdout.trim(), "isolated fixture child passed");
    assert.equal(result.stderr, "");
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("fixture rejects missing or nonliteral loopback endpoints before a subprocess can start", () => {
  for (const origin of [undefined, "", "https://parent.invalid", "http://localhost:1234", "http://127.0.0.1",
    "https://127.0.0.1:1234", "http://127.0.0.1:1234/api", "http://user@127.0.0.1:1234", "http://127.0.0.1:1234?x=1"]) {
    assert.throws(() => fixtureEndpoints(origin));
  }
  assert.throws(() => fixtureEnvironment("http://127.0.0.1:1", "relative-home", poison));
});

test("actual read-only CLI uses only the explicitly bound localhost fixture with synthetic auth", async () => {
  const home = await mkdtemp(join(tmpdir(), "editor-local-cli-"));
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url!);
    assert.equal(request.headers.authorization, "Bearer synthetic-token");
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(request.url?.includes("/sso/")
      ? { code: 200, data: { user: { id: "synthetic-user" } } }
      : { success: true, code: 200, data: [] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const env = fixtureEnvironment(`http://127.0.0.1:${address.port}`, home, poison);
    const result = await execute(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
      "datasources-list", "--json"], { env });
    assert.deepEqual(JSON.parse(result.stdout).data.items, []);
    assert.equal(result.stderr, "");
    assert.deepEqual(requests, ["/api/sso/user/info/current?productCode=hiq_square", "/api/dataset/datasourceInfo/getTenantDatasource"]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(home, { recursive: true, force: true });
  }
});
