import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { readStoredCredential } from "../src/login.js";
import { EditorClientError } from "../src/types.js";

test("conflicting explicit credentials are a configuration error", () => {
  const previous = { ...process.env };
  try {
    process.env.HIQ_EDITOR_TOKEN = "synthetic-token";
    process.env.HIQ_EDITOR_API_KEY = "synthetic-key";
    assert.throws(loadConfig, (error: unknown) => error instanceof EditorClientError && error.kind === "config");
  } finally { process.env = previous; }
});

test("an explicitly blank host credential cannot fall back to stored login", () => {
  const previous = { ...process.env };
  try {
    process.env.HIQ_EDITOR_TOKEN = " ";
    delete process.env.HIQ_EDITOR_API_KEY;
    assert.throws(loadConfig, (error: unknown) => error instanceof EditorClientError
      && error.kind === "config" && error.message.includes("stored login was not used"));
  } finally { process.env = previous; }
});

test("missing login is distinct from a damaged credential file, which remains unchanged", async () => {
  const directory = await mkdtemp(join(tmpdir(), "editor-config-"));
  const path = join(directory, "credentials.json");
  try {
    assert.equal(readStoredCredential(path), undefined);
    for (const contents of ['{"token":"DO-NOT-LOG', '{"token":23}', '{}', '{"token":" "}']) {
      await writeFile(path, contents);
      assert.throws(() => readStoredCredential(path), (error: unknown) => error instanceof EditorClientError
        && error.kind === "config" && !error.message.includes("DO-NOT-LOG"));
      assert.equal(await readFile(path, "utf8"), contents);
    }
    await writeFile(path, JSON.stringify({ token: " synthetic-token " }));
    assert.deepEqual(readStoredCredential(path), { kind: "access-token", value: "synthetic-token" });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
