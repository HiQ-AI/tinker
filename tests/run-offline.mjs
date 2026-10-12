import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureEnvironment } from "./fixtureEnvironment.mjs";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const home = await mkdtemp(join(tmpdir(), "hiq-editor-offline-tests-"));
try {
  // Individual HTTP fixtures replace this closed loopback port explicitly.
  const env = fixtureEnvironment("http://127.0.0.1:1", home);
  if (process.env.HIQ_EDITOR_TEST_NATIVE_BUNDLE !== undefined) {
    env.HIQ_EDITOR_TEST_NATIVE_BUNDLE = process.env.HIQ_EDITOR_TEST_NATIVE_BUNDLE;
  }
  const files = (await readdir(testDirectory)).filter((name) => name.endsWith(".test.ts")).sort();
  const child = spawn(process.execPath, ["--import", "tsx", "--test", ...files.map((name) => join(testDirectory, name))], {
    cwd: dirname(testDirectory), env, stdio: "inherit",
  });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
} finally {
  await rm(home, { recursive: true, force: true });
}
