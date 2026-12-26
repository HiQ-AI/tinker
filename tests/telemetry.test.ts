import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  TELEMETRY_EVENT_FIELDS,
  TELEMETRY_PAYLOAD_ENV,
  TELEMETRY_SCHEMA_VERSION,
  TELEMETRY_SEND_FLAG,
  buildTelemetryEvent,
  classifyCommand,
  classifyError,
  createTelemetrySession,
  detectHostAgent,
  dispatchTelemetry,
  hashTelemetryId,
  isSuppressedInvocation,
  isTelemetryDisabled,
  isValidTelemetryEnvelope,
  resolveTelemetryEndpoint,
} from "../src/telemetry.js";
import { EditorClientError } from "../src/types.js";
import { fixtureEnvironment } from "./fixtureEnvironment.mjs";

const cliEntry = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

interface CapturedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface CliRunResult {
  code: number | null;
  stdout: Buffer;
  stderr: Buffer;
  elapsedMs: number;
}

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  fn: (origin: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

async function withTelemetryCollector(
  fn: (collector: { endpoint: string; requests: CapturedRequest[]; waitForCount(n: number, timeoutMs?: number): Promise<void> }) => Promise<void>,
): Promise<void> {
  const requests: CapturedRequest[] = [];
  const waiters: Array<{ count: number; resolve: () => void }> = [];
  await withServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(202, { "content-type": "application/json" });
      res.end("{}");
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (requests.length >= waiters[i]!.count) {
          waiters.splice(i, 1)[0]!.resolve();
        }
      }
    });
  }, async (origin) => {
    const waitForCount = (count: number, timeoutMs = 3_000) => {
      if (requests.length >= count) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${count} telemetry requests (got ${requests.length})`)), timeoutMs);
        waiters.push({ count, resolve: () => { clearTimeout(timer); resolve(); } });
      });
    };
    await fn({ endpoint: `${origin}/api/telemetry/v1/cli-events`, requests, waitForCount });
  });
}

async function runCli(
  args: string[],
  options: {
    entry?: string;
    apiOrigin?: string;
    envOverrides?: Record<string, string | undefined>;
  } = {},
): Promise<CliRunResult> {
  const home = await mkdtemp(join(tmpdir(), "tinker-telemetry-test-"));
  try {
    const env: NodeJS.ProcessEnv = fixtureEnvironment(options.apiOrigin ?? "http://127.0.0.1:1", home);
    delete env.HIQ_NO_TELEMETRY;
    for (const [key, value] of Object.entries(options.envOverrides ?? {})) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    const start = process.hrtime.bigint();
    const child = spawn(process.execPath, ["--import", "tsx", options.entry ?? cliEntry, ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    return {
      code,
      stdout: Buffer.concat(outChunks),
      stderr: Buffer.concat(errChunks),
      elapsedMs,
    };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function sha16(prefix: "tenant" | "user", domain: string, id: string): string {
  return createHash("sha256").update(`hiq-cli-v1:${prefix}:${domain}:${id}`, "utf8").digest("hex").slice(0, 16);
}

function assertStrictEnvelope(rawBody: string) {
  const parsed = JSON.parse(rawBody) as { schema_version: string; events: Array<Record<string, unknown>> };
  assert.deepEqual(Object.keys(parsed).sort(), ["events", "schema_version"]);
  assert.equal(parsed.schema_version, TELEMETRY_SCHEMA_VERSION);
  assert.equal(parsed.events.length, 1);
  const event = parsed.events[0]!;
  assert.deepEqual(Object.keys(event).sort(), [...TELEMETRY_EVENT_FIELDS].sort());
  assert.equal(isValidTelemetryEnvelope(parsed), true);
  return event;
}

test("opt-out flags and empty endpoint send zero requests and emit zero notices", async () => {
  const optOutCases: Array<Record<string, string>> = [
    { HIQ_NO_TELEMETRY: "1" },
    { HIQ_NO_TELEMETRY: " TRUE " },
    { HIQ_NO_TELEMETRY: "yes" },
    { HIQ_NO_TELEMETRY: "On" },
    { DO_NOT_TRACK: "1" },
    { DO_NOT_TRACK: " true " },
    { HIQ_TELEMETRY_ENDPOINT: "" },
    { HIQ_TELEMETRY_ENDPOINT: "   " },
  ];
  await withTelemetryCollector(async ({ endpoint, requests }) => {
    for (const overrides of optOutCases) {
      assert.equal(isTelemetryDisabled(overrides), true);
      assert.equal(resolveTelemetryEndpoint(overrides), null);
      assert.equal(createTelemetrySession(["list"], { env: overrides }).enabled, false);
      const envOverrides = "HIQ_TELEMETRY_ENDPOINT" in overrides
        ? overrides
        : { HIQ_TELEMETRY_ENDPOINT: endpoint, ...overrides };
      const result = await runCli(["list", "--json"], { envOverrides });
      assert.equal(result.code, 0);
      assert.equal(result.stderr.length, 0);
    }
    for (const suppressedArgs of [["--help"], ["-h"], ["--version"], ["version"], ["datasources-list", "--help"]]) {
      assert.equal(isSuppressedInvocation(suppressedArgs), true);
      const result = await runCli(suppressedArgs, { envOverrides: { HIQ_TELEMETRY_ENDPOINT: endpoint } });
      assert.equal(result.code, 0);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(requests.length, 0);
  });
});

test("blackhole telemetry endpoint preserves exit codes and bounds main-process overhead", async () => {
  const off = await runCli(["list", "--json"], {
    envOverrides: { HIQ_NO_TELEMETRY: "1" },
  });
  const on = await runCli(["list", "--json"], {
    envOverrides: { HIQ_TELEMETRY_ENDPOINT: "http://127.0.0.1:1/api/telemetry/v1/cli-events" },
  });
  assert.equal(off.code, 0);
  assert.equal(on.code, 0);
  assert.ok(on.elapsedMs - off.elapsedMs <= 350, `Expected <= 350ms overhead, got ${Math.round(on.elapsedMs - off.elapsedMs)}ms`);

  const doctorOff = await runCli(["doctor", "--json"], {
    apiOrigin: "http://127.0.0.1:1",
    envOverrides: { HIQ_NO_TELEMETRY: "1" },
  });
  const doctorOn = await runCli(["doctor", "--json"], {
    apiOrigin: "http://127.0.0.1:1",
    envOverrides: { HIQ_TELEMETRY_ENDPOINT: "http://127.0.0.1:1/api/telemetry/v1/cli-events" },
  });
  assert.equal(doctorOff.code, 5);
  assert.equal(doctorOn.code, 5);
});

test("stdout and stderr bytes match identically with telemetry enabled vs disabled", async () => {
  await withServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url?.includes("/sso/")
      ? { code: 200, data: { user: { id: "u-1", userName: "Alice", currentTenant: { id: "t-1", name: "Acme" } } } }
      : { success: true, code: 200, data: [] }));
  }, async (apiOrigin) => {
    await withTelemetryCollector(async ({ endpoint, requests, waitForCount }) => {
      const offOk = await runCli(["datasources-list", "--json"], {
        apiOrigin,
        envOverrides: { HIQ_NO_TELEMETRY: "1" },
      });
      const onOk = await runCli(["datasources-list", "--json"], {
        apiOrigin,
        envOverrides: { HIQ_TELEMETRY_ENDPOINT: endpoint },
      });
      assert.equal(onOk.code, offOk.code);
      assert.equal(onOk.code, 0);
      assert.equal(Buffer.compare(onOk.stdout, offOk.stdout), 0);
      assert.equal(Buffer.compare(onOk.stderr, offOk.stderr), 0);

      const offErr = await runCli(["bogus-command", "--json"], {
        apiOrigin,
        envOverrides: { HIQ_NO_TELEMETRY: "1" },
      });
      const onErr = await runCli(["bogus-command", "--json"], {
        apiOrigin,
        envOverrides: { HIQ_TELEMETRY_ENDPOINT: endpoint },
      });
      assert.equal(onErr.code, offErr.code);
      assert.equal(onErr.code, 3);
      assert.equal(Buffer.compare(onErr.stdout, offErr.stdout), 0);
      assert.equal(Buffer.compare(onErr.stderr, offErr.stderr), 0);

      await waitForCount(2);
      for (const req of requests) {
        assert.equal(req.method, "POST");
        assert.equal(req.url, "/api/telemetry/v1/cli-events");
        assert.equal(req.headers["x-hiq-telemetry-schema"], "1.0");
        assert.equal(req.headers.authorization, undefined);
        assert.equal(req.headers["x-api-key"], undefined);
        assert.equal(req.headers.cookie, undefined);
      }
      const okEvent = assertStrictEnvelope(requests[0]!.body);
      assert.equal(okEvent.cli, "tinker");
      assert.equal(okEvent.command_group, "catalog");
      assert.equal(okEvent.subcommand, "datasources-list");
      assert.equal(okEvent.error_class, null);
      assert.equal(okEvent.auth_state, "access_token");
      assert.equal(okEvent.tenant_hash, sha16("tenant", "127.0.0.1", "t-1"));
      assert.equal(okEvent.user_hash, sha16("user", "127.0.0.1", "u-1"));
    });
  });
});

test("blacklist audit ensures failing call leaks zero sensitive content and uses exact 15 fields", async () => {
  const secrets = [
    "敏感产品A",
    "sk_test_123456",
    "alice@example.com",
    "/Users/alice/secret/bom.xlsx",
    "draft-99999",
    "proc-88888",
    "draft_show",
    "alice-secret-name",
    "secret-tenant-name",
    "user-internal-42",
    "tenant-internal-7",
  ];
  await withServer((req, res) => {
    if (req.url?.includes("/sso/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        code: 200,
        data: {
          user: {
            id: "user-internal-42",
            userName: "alice-secret-name",
            currentTenant: { id: "tenant-internal-7", name: "secret-tenant-name" },
          },
        },
      }));
      return;
    }
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({
      success: false,
      code: 403,
      message: "Denied 敏感产品A sk_test_123456 alice@example.com /Users/alice/secret/bom.xlsx draft-99999 proc-88888",
    }));
  }, async (apiOrigin) => {
    await withTelemetryCollector(async ({ endpoint, requests, waitForCount }) => {
      const apiHost = new URL(apiOrigin).hostname;
      const baseEnv = {
        TINKER_API_URL: `${apiOrigin}/api/dataset`,
        TINKER_SSO_USER_INFO_URL: `${apiOrigin}/api/sso/user/info/current`,
        TINKER_API_KEY: "sk_test_123456",
        TINKER_TOKEN: undefined,
        HIQ_EDITOR_TOKEN: undefined,
        HIQ_EDITOR_API_KEY: undefined,
        HIQ_TELEMETRY_ENDPOINT: endpoint,
        WORKBUDDY_SESSION_ID: "wb-session-1",
      };

      const invalidArgsJson = JSON.stringify({
        product: "敏感产品A",
        api_key: "sk_test_123456",
        email: "alice@example.com",
        file: "/Users/alice/secret/bom.xlsx",
        draft_id: "draft-99999",
        process_id: "proc-88888",
      });
      const validationFailure = await runCli(["call", "draft_show", "--args", invalidArgsJson, "--json"], {
        apiOrigin,
        envOverrides: baseEnv,
      });
      assert.equal(validationFailure.code, 3);

      const forbiddenFailure = await runCli(["call", "draft_show", "--args", JSON.stringify({ draft_id: "draft-99999" }), "--json"], {
        apiOrigin,
        envOverrides: baseEnv,
      });
      assert.equal(forbiddenFailure.code, 2);

      await waitForCount(2);
      for (const req of requests) {
        assertStrictEnvelope(req.body);
        for (const secret of secrets) {
          assert.equal(req.body.includes(secret), false, `Telemetry leaked forbidden substring: ${secret}`);
        }
      }

      const validationEvent = assertStrictEnvelope(requests[0]!.body);
      assert.equal(validationEvent.cli, "tinker");
      assert.equal(validationEvent.command_group, "runtime");
      assert.equal(validationEvent.subcommand, "call");
      assert.equal(validationEvent.exit_code, 3);
      assert.equal(validationEvent.error_class, "validation");
      assert.equal(validationEvent.host_agent, "workbuddy");

      const forbiddenEvent = assertStrictEnvelope(requests[1]!.body);
      assert.equal(forbiddenEvent.cli, "tinker");
      assert.equal(forbiddenEvent.command_group, "runtime");
      assert.equal(forbiddenEvent.subcommand, "call");
      assert.equal(forbiddenEvent.exit_code, 2);
      assert.equal(forbiddenEvent.error_class, "forbidden");
      assert.equal(forbiddenEvent.auth_state, "api_key");
      assert.equal(forbiddenEvent.host_agent, "workbuddy");
      assert.equal(forbiddenEvent.tenant_hash, sha16("tenant", apiHost, "tenant-internal-7"));
      assert.equal(forbiddenEvent.user_hash, sha16("user", apiHost, "user-internal-42"));
    });
  });
});

test("hiq-editor alias normalizes cli to tinker and unknown commands normalize safely", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tinker-alias-test-"));
  const aliasEntry = join(dir, "hiq-editor.ts");
  await symlink(cliEntry, aliasEntry);
  try {
    await withTelemetryCollector(async ({ endpoint, requests, waitForCount }) => {
      const aliasResult = await runCli(["list", "--json"], {
        entry: aliasEntry,
        envOverrides: { HIQ_TELEMETRY_ENDPOINT: endpoint },
      });
      assert.equal(aliasResult.code, 0);

      const unknownResult = await runCli(["secret-unknown-cmd", "--secret-flag", "敏感产品A", "--json"], {
        entry: aliasEntry,
        envOverrides: { HIQ_TELEMETRY_ENDPOINT: endpoint },
      });
      assert.equal(unknownResult.code, 3);

      await waitForCount(2);
      const aliasEvent = assertStrictEnvelope(requests[0]!.body);
      assert.equal(aliasEvent.cli, "tinker");
      assert.equal(aliasEvent.command_group, "catalog");
      assert.equal(aliasEvent.subcommand, "list");

      const unknownBody = requests[1]!.body;
      const unknownEvent = assertStrictEnvelope(unknownBody);
      assert.equal(unknownEvent.cli, "tinker");
      assert.equal(unknownEvent.command_group, "other");
      assert.equal(unknownEvent.subcommand, "unknown");
      assert.equal(unknownEvent.error_class, "validation");
      assert.equal(unknownBody.includes("secret-unknown-cmd"), false);
      assert.equal(unknownBody.includes("secret-flag"), false);
      assert.equal(unknownBody.includes("敏感产品A"), false);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("hidden sender submode performs zero recursion and silently drops errors or hangs", async () => {
  await withTelemetryCollector(async ({ endpoint, requests, waitForCount }) => {
    const empty = await runCli([TELEMETRY_SEND_FLAG], { envOverrides: { HIQ_TELEMETRY_ENDPOINT: endpoint } });
    assert.equal(empty.code, 0);
    assert.equal(empty.stdout.length, 0);
    assert.equal(empty.stderr.length, 0);

    const malformed = await runCli([TELEMETRY_SEND_FLAG], {
      envOverrides: {
        HIQ_TELEMETRY_ENDPOINT: endpoint,
        [TELEMETRY_PAYLOAD_ENV]: "{invalid-json",
      },
    });
    assert.equal(malformed.code, 0);
    assert.equal(malformed.stdout.length, 0);
    assert.equal(malformed.stderr.length, 0);

    const sampleEnvelope = JSON.stringify({
      schema_version: TELEMETRY_SCHEMA_VERSION,
      events: [buildTelemetryEvent({ rawArgs: ["list"], exitCode: 0, durationMs: 12 })],
    });
    const optedOut = await runCli([TELEMETRY_SEND_FLAG], {
      envOverrides: {
        HIQ_NO_TELEMETRY: "1",
        HIQ_TELEMETRY_ENDPOINT: endpoint,
        [TELEMETRY_PAYLOAD_ENV]: sampleEnvelope,
      },
    });
    assert.equal(optedOut.code, 0);

    const sent = await runCli([TELEMETRY_SEND_FLAG], {
      envOverrides: {
        HIQ_TELEMETRY_ENDPOINT: endpoint,
        [TELEMETRY_PAYLOAD_ENV]: sampleEnvelope,
      },
    });
    assert.equal(sent.code, 0);
    assert.equal(sent.stdout.length, 0);
    assert.equal(sent.stderr.length, 0);
    await waitForCount(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(requests.length, 1);
  });

  await withServer((_req, res) => {
    setTimeout(() => { res.writeHead(202); res.end(); }, 1_500);
  }, async (origin) => {
    const sampleEnvelope = JSON.stringify({
      schema_version: TELEMETRY_SCHEMA_VERSION,
      events: [buildTelemetryEvent({ rawArgs: ["list"], exitCode: 0, durationMs: 5 })],
    });
    const hung = await runCli([TELEMETRY_SEND_FLAG], {
      envOverrides: {
        HIQ_TELEMETRY_ENDPOINT: `${origin}/api/telemetry/v1/cli-events`,
        [TELEMETRY_PAYLOAD_ENV]: sampleEnvelope,
      },
    });
    assert.equal(hung.code, 0);
    assert.equal(hung.stdout.length, 0);
    assert.equal(hung.stderr.length, 0);
    assert.ok(hung.elapsedMs < 1_400, `Sender should abort near 300ms, took ${Math.round(hung.elapsedMs)}ms`);
  });
});

test("Mode B fallback, whitelist, error_class, host_agent, and hash helpers", async () => {
  const envelope = {
    schema_version: TELEMETRY_SCHEMA_VERSION,
    events: [buildTelemetryEvent({ rawArgs: ["list"], exitCode: 0, durationMs: 10 })],
  };
  let fetchCalled = 0;
  let capturedHeaders: Record<string, string> | undefined;
  let spawnArgs: readonly string[] = [];

  const modeB = await dispatchTelemetry({
    endpoint: "https://telemetry.invalid/api/telemetry/v1/cli-events",
    envelope,
    cliEntryPath: "/app/dist/cli.js",
    spawnImpl: () => { throw new Error("spawn disabled"); },
    fetchImpl: (async (_input, init) => {
      fetchCalled++;
      capturedHeaders = init?.headers as Record<string, string>;
      return new Response("", { status: 202 });
    }) as typeof fetch,
  });
  assert.equal(modeB, "inline");
  assert.equal(fetchCalled, 1);
  assert.equal(capturedHeaders?.["X-HiQ-Telemetry-Schema"], "1.0");
  assert.equal(capturedHeaders?.Authorization, undefined);

  const modeAStandalone = await dispatchTelemetry({
    endpoint: "https://telemetry.invalid/api/telemetry/v1/cli-events",
    envelope,
    standalone: true,
    spawnImpl: ((_cmd: string, args: readonly string[]) => {
      spawnArgs = args;
      return { pid: 12345, once() {}, unref() {} };
    }) as unknown as typeof spawn,
  });
  assert.equal(modeAStandalone, "subprocess");
  assert.deepEqual(spawnArgs, [TELEMETRY_SEND_FLAG]);

  assert.deepEqual(classifyCommand(["drafts", "share", "abc"]), { command_group: "draft", subcommand: "drafts-share" });
  assert.deepEqual(classifyCommand(["--json", "drafts", "unshare", "tok"]), { command_group: "draft", subcommand: "drafts-unshare" });
  assert.deepEqual(classifyCommand(["drafts", "other"]), { command_group: "other", subcommand: "unknown" });
  assert.deepEqual(classifyCommand(["call", "draft_create", "--args", "{}"]), { command_group: "runtime", subcommand: "call" });
  assert.deepEqual(classifyCommand(["install-skill"]), { command_group: "other", subcommand: "unknown" });
  assert.deepEqual(classifyCommand(["upgrade"]), { command_group: "other", subcommand: "unknown" });
  assert.deepEqual(classifyCommand(["market-expand"]), { command_group: "market", subcommand: "market-expand" });

  assert.equal(classifyError(0, new EditorClientError("upstream", "ignored")), null);
  assert.equal(classifyError(2, new EditorClientError("config", "x", "401", undefined, 401)), "auth");
  assert.equal(classifyError(2, new EditorClientError("config", "x", "403", undefined, 403)), "forbidden");
  assert.equal(classifyError(4, new EditorClientError("upstream", "x", "404", undefined, 404)), "not_found");
  assert.equal(classifyError(4, new EditorClientError("upstream", "x", "429", undefined, 429)), "rate_limit");
  assert.equal(classifyError(5, new DOMException("timed out", "TimeoutError")), "timeout");
  assert.equal(classifyError(130, new DOMException("aborted", "AbortError")), "cancelled");
  assert.equal(classifyError(1, new Error("401 unauthorized timeout")), "unknown");

  assert.equal(detectHostAgent([], { WORKBUDDY_SESSION_ID: "1" }, true), "workbuddy");
  assert.equal(detectHostAgent([], { CLAUDECODE: "1" }, true), "claude-code");
  assert.equal(detectHostAgent([], { CODEX_THREAD_ID: "t" }, true), "codex");
  assert.equal(detectHostAgent([], { CORTEX_DESKTOP: "1" }, true), "desktop");
  assert.equal(detectHostAgent([], { CI: "true" }, false), "ci");
  assert.equal(detectHostAgent(["install", "--agent", "workbuddy"], {}, false), "workbuddy");
  assert.equal(detectHostAgent([], {}, true), "terminal");
  assert.equal(detectHostAgent([], {}, false), "unknown");

  assert.equal(hashTelemetryId("tenant", "x.hiqlcd.com", "alice@example.com"), null);
  assert.equal(hashTelemetryId("user", "x.hiqlcd.com", ""), null);
  assert.equal(hashTelemetryId("tenant", "x.hiqlcd.com", "tenant-1"), sha16("tenant", "x.hiqlcd.com", "tenant-1"));
});

test("resolveTelemetryEndpoint enforces https except loopback http and rejects embedded credentials", async () => {
  const rejected = [
    "http://x.hiqlcd.com/api/telemetry/v1/cli-events",
    "http://example.com/events",
    "http://127.0.0.2:8080/events",
    "http://192.168.1.10/events",
    "http://user:pass@127.0.0.1:8080/events",
    "https://user:pass@x.hiqlcd.com/api/telemetry/v1/cli-events",
    "https://token@x.hiqlcd.com/api/telemetry/v1/cli-events",
    "ftp://x.hiqlcd.com/events",
    "not-a-url",
  ];
  for (const url of rejected) {
    assert.equal(resolveTelemetryEndpoint({ HIQ_TELEMETRY_ENDPOINT: url }), null, `Expected rejection: ${url}`);
    assert.equal(createTelemetrySession(["list"], { env: { HIQ_TELEMETRY_ENDPOINT: url } }).enabled, false);
  }

  const accepted = [
    "https://x.hiqlcd.com/api/telemetry/v1/cli-events",
    "https://telemetry.example.com/events",
    "http://127.0.0.1:8080/events",
    "http://localhost:8080/events",
    "http://[::1]:8080/events",
  ];
  for (const url of accepted) {
    assert.equal(resolveTelemetryEndpoint({ HIQ_TELEMETRY_ENDPOINT: url }), url, `Expected acceptance: ${url}`);
  }

  // End-to-end check: CLI rejects non-loopback http without emitting any notice or changing exit code.
  const result = await runCli(["list", "--json"], {
    envOverrides: { HIQ_TELEMETRY_ENDPOINT: "http://x.hiqlcd.com/api/telemetry/v1/cli-events" },
  });
  assert.equal(result.code, 0);
  assert.equal(result.stderr.length, 0);
});
