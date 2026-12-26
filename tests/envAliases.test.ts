import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configuredEndpoints, configuredOAuthUrl, loadConfig } from "../src/config.js";
import { EditorClientError } from "../src/types.js";

const MANAGED_VARS = [
  "TINKER_API_URL",
  "TINKER_SSO_USER_INFO_URL",
  "TINKER_OAUTH_URL",
  "TINKER_TOKEN",
  "TINKER_API_KEY",
  "HIQ_EDITOR_API_URL",
  "HIQ_EDITOR_SSO_USER_INFO_URL",
  "HIQ_EDITOR_OAUTH_URL",
  "HIQ_EDITOR_TOKEN",
  "HIQ_EDITOR_API_KEY",
] as const;

async function withEnv(
  vars: Partial<Record<(typeof MANAGED_VARS)[number], string>>,
  fn: () => Promise<void> | void,
): Promise<void> {
  const previous = { ...process.env };
  const home = await mkdtemp(join(tmpdir(), "tinker-env-aliases-"));
  try {
    for (const key of MANAGED_VARS) delete process.env[key];
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.XDG_CONFIG_HOME = join(home, ".config");
    for (const [key, value] of Object.entries(vars)) {
      if (value !== undefined) process.env[key] = value;
    }
    await fn();
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
    await rm(home, { recursive: true, force: true });
  }
}

test("TINKER_* credentials take precedence over legacy HIQ_EDITOR_*", async () => {
  await withEnv(
    {
      TINKER_TOKEN: "canonical-token",
      HIQ_EDITOR_TOKEN: "legacy-token",
    },
    async () => {
      const cfg = await loadConfig();
      assert.deepEqual(cfg.credential, { kind: "access-token", value: "canonical-token", source: "env" });
    },
  );

  await withEnv(
    {
      TINKER_API_KEY: "canonical-key",
      HIQ_EDITOR_API_KEY: "legacy-key",
    },
    async () => {
      const cfg = await loadConfig();
      assert.deepEqual(cfg.credential, { kind: "api-key", value: "canonical-key", source: "env" });
    },
  );
});

test("legacy HIQ_EDITOR_* credentials work as fallback when TINKER_* is unset", async () => {
  await withEnv({ HIQ_EDITOR_TOKEN: "legacy-token" }, async () => {
    const cfg = await loadConfig();
    assert.deepEqual(cfg.credential, { kind: "access-token", value: "legacy-token", source: "env" });
  });

  await withEnv({ HIQ_EDITOR_API_KEY: "legacy-key" }, async () => {
    const cfg = await loadConfig();
    assert.deepEqual(cfg.credential, { kind: "api-key", value: "legacy-key", source: "env" });
  });
});

test("TINKER_* endpoints take precedence and HIQ_EDITOR_* endpoints fall back", async () => {
  await withEnv(
    {
      TINKER_API_URL: "https://uat-1.hiqlcd.com/api/dataset/",
      TINKER_SSO_USER_INFO_URL: "https://uat-1.hiqlcd.com/api/sso/user/info/current",
      TINKER_OAUTH_URL: "https://uat-1.hiqlcd.com/oidc",
      HIQ_EDITOR_API_URL: "https://uat-2.hiqlcd.com/api/dataset",
      HIQ_EDITOR_SSO_USER_INFO_URL: "https://uat-2.hiqlcd.com/api/sso/user/info/current",
      HIQ_EDITOR_OAUTH_URL: "https://uat-2.hiqlcd.com/oidc",
    },
    () => {
      assert.deepEqual(configuredEndpoints(), {
        apiUrl: "https://uat-1.hiqlcd.com/api/dataset",
        ssoUserInfoUrl: "https://uat-1.hiqlcd.com/api/sso/user/info/current",
      });
      assert.equal(configuredOAuthUrl(), "https://uat-1.hiqlcd.com/oidc");
    },
  );

  await withEnv(
    {
      HIQ_EDITOR_API_URL: "https://uat-2.hiqlcd.com/api/dataset/",
      HIQ_EDITOR_SSO_USER_INFO_URL: "https://uat-2.hiqlcd.com/api/sso/user/info/current",
      HIQ_EDITOR_OAUTH_URL: "https://uat-2.hiqlcd.com/oidc",
    },
    () => {
      assert.deepEqual(configuredEndpoints(), {
        apiUrl: "https://uat-2.hiqlcd.com/api/dataset",
        ssoUserInfoUrl: "https://uat-2.hiqlcd.com/api/sso/user/info/current",
      });
      assert.equal(configuredOAuthUrl(), "https://uat-2.hiqlcd.com/oidc");
    },
  );

  await withEnv(
    {
      TINKER_OAUTH_URL: "",
      HIQ_EDITOR_OAUTH_URL: "https://uat-2.hiqlcd.com/oidc",
    },
    () => {
      assert.equal(configuredOAuthUrl(), undefined);
    },
  );
});

test("same-prefix and cross-prefix token/api-key combinations are mutually exclusive", async () => {
  const conflicts = [
    { TINKER_TOKEN: "t", TINKER_API_KEY: "k" },
    { HIQ_EDITOR_TOKEN: "t", HIQ_EDITOR_API_KEY: "k" },
    { TINKER_TOKEN: "t", HIQ_EDITOR_API_KEY: "k" },
    { HIQ_EDITOR_TOKEN: "t", TINKER_API_KEY: "k" },
  ];
  for (const vars of conflicts) {
    await withEnv(vars, async () => {
      await assert.rejects(
        () => loadConfig(),
        (error: unknown) =>
          error instanceof EditorClientError &&
          error.kind === "config" &&
          error.message.includes("mutually exclusive"),
      );
    });
  }
});

test("explicit blank credentials refuse fallback to legacy variables and stored login", async () => {
  const cases = [
    { TINKER_TOKEN: "" },
    { TINKER_TOKEN: "   " },
    { TINKER_API_KEY: "" },
    { HIQ_EDITOR_TOKEN: " " },
    { HIQ_EDITOR_API_KEY: "" },
    { TINKER_TOKEN: "", HIQ_EDITOR_TOKEN: "legacy-token" },
    { TINKER_API_KEY: "   ", HIQ_EDITOR_API_KEY: "legacy-key" },
  ];
  for (const vars of cases) {
    await withEnv(vars, async () => {
      await assert.rejects(
        () => loadConfig(),
        (error: unknown) =>
          error instanceof EditorClientError &&
          error.kind === "config" &&
          error.message.includes("stored login was not used"),
      );
    });
  }
});

test("no env credentials leaves credential undefined when no stored login exists", async () => {
  await withEnv({}, async () => {
    const cfg = await loadConfig();
    assert.equal(cfg.credential, undefined);
  });
});

test("fixture-style empty unused credential allows the active credential", async () => {
  await withEnv(
    {
      TINKER_TOKEN: "active-token",
      TINKER_API_KEY: "",
    },
    async () => {
      const cfg = await loadConfig();
      assert.deepEqual(cfg.credential, { kind: "access-token", value: "active-token", source: "env" });
    },
  );
  await withEnv(
    {
      HIQ_EDITOR_TOKEN: "legacy-token",
      HIQ_EDITOR_API_KEY: "",
    },
    async () => {
      const cfg = await loadConfig();
      assert.deepEqual(cfg.credential, { kind: "access-token", value: "legacy-token", source: "env" });
    },
  );
});
