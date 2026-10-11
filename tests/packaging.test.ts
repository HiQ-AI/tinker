import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { runtimePlatform } from "../src/installation.js";

const run = promisify(execFile);
const repository = resolve(import.meta.dirname, "..");
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
async function temporary(t: { after(fn: () => Promise<void>): void }) {
  const path = await mkdtemp(join(tmpdir(), "editor-packaging-test-"));
  t.after(() => rm(path, { recursive: true, force: true })); return path;
}
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

test("POSIX bootstrap verifies mandatory receipts then passes only explicit installation parameters to the bundle", { skip: process.platform !== "linux" }, async t => {
  const parent = await temporary(t), platform = runtimePlatform(), version = "0.12.0-dev.1", payloadSha256 = "a".repeat(64);
  const rootName = `hiq-editor-${version}-${payloadSha256.slice(0, 12)}-${platform}`;
  const directory = join(parent, "commands 用户"), installRoot = join(parent, "runtime 用户"), home = join(parent, "home"), invocation = join(parent, "invocation.txt"), invokedReceipt = join(parent, "invoked-receipt.json");
  const launcher = join(parent, rootName, "bin/hiq-editor"); await mkdir(dirname(launcher), { recursive: true });
  await writeFile(launcher, `#!/bin/sh\nprintf '%s\\n' "$@" > ${shellQuote(invocation)}\nwhile [ "$#" -gt 0 ]; do\n  if [ "$1" = '--release-receipt' ]; then cp "$2" ${shellQuote(invokedReceipt)}; break; fi\n  shift\ndone\nprintf '%s\\n' '{"ok":true,"fixture":true}'\n`); await chmod(launcher, 0o755);
  const archive = join(parent, "archive.tar.gz"); await run("tar", ["-czf", archive, "-C", parent, rootName]);
  const archiveBytes = await readFile(archive);
  const receipt = { schemaVersion: 1, name: "@hiq-ai/hiq-editor", version, platform, payloadSha256,
    archive: { file: `hiq-editor-${platform}.tar.gz`, rootDirectory: rootName, sha256: digest(archiveBytes), bytes: archiveBytes.length } };
  const responses = new Map<string, Uint8Array>([
    ["/editor/latest/latest.json", Buffer.from(JSON.stringify({ schemaVersion: 1, version }))],
    [`/editor/releases/v${version}/hiq-editor-${platform}.manifest.json`, Buffer.from(JSON.stringify(receipt))],
    [`/editor/releases/v${version}/hiq-editor-${platform}.tar.gz`, archiveBytes],
  ]);
  const server = createServer((request, response) => { const content = responses.get(request.url ?? ""); response.statusCode = content ? 200 : 404; response.end(content); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address(); assert(address && typeof address !== "string");
  const source = `http://127.0.0.1:${address.port}/editor`;
  await mkdir(home); await writeFile(join(home, ".zshrc"), "original shell config");
  await run("sh", [join(repository, "scripts/install.sh"), "--source", source, "--directory", directory, "--install-root", installRoot, "--agent", "none", "--yes"], { env: { HOME: home, PATH: "/usr/bin:/bin" } });
  const invoked = (await readFile(invocation, "utf8")).trim().split("\n");
  const receiptPath = invoked[8]; assert(receiptPath?.endsWith("/release-manifest.json"));
  assert.deepEqual(invoked, ["install", "--directory", directory, "--install-root", installRoot, "--agent", "none", "--release-receipt", receiptPath, "--json", "--yes"]);
  assert.deepEqual(JSON.parse(await readFile(invokedReceipt, "utf8")), receipt);
  assert.equal(await readFile(join(home, ".zshrc"), "utf8"), "original shell config");
  // Archive corruption must not reach the extracted executable.
  await rm(invocation); responses.set(`/editor/releases/v${version}/hiq-editor-${platform}.tar.gz`, Buffer.from("corrupt"));
  await assert.rejects(run("sh", [join(repository, "scripts/install.sh"), "--source", source, "--directory", directory, "--install-root", installRoot, "--agent", "none"], { env: { HOME: home, PATH: "/usr/bin:/bin" } }), error => String((error as { stderr?: string }).stderr).includes("archive size differs"));
  await assert.rejects(readFile(invocation), { code: "ENOENT" });
  // A missing mandatory manifest also stops; no advisory checksum bypass.
  responses.delete(`/editor/releases/v${version}/hiq-editor-${platform}.manifest.json`);
  await assert.rejects(run("sh", [join(repository, "scripts/install.sh"), "--source", source, "--agent", "none"], { env: { HOME: home, PATH: "/usr/bin:/bin" } }));
  await assert.rejects(readFile(invocation), { code: "ENOENT" });
});

test("mirror dry-run verifies all five receipts; incomplete notices or corrupt artifacts block before upload", { skip: process.platform !== "linux" }, async t => {
  const directory = await temporary(t), version = "0.12.0-dev.1", files: { file: string; bytes: Buffer }[] = [];
  const manifests = new Map<string, Record<string, unknown>>();
  for (const platform of ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64"]) {
    const archiveName = `hiq-editor-${platform}.tar.gz`, bytes = Buffer.from(`fixture archive ${platform}`), payloadSha256 = digest(bytes);
    const manifest = { schemaVersion: 1, name: "@hiq-ai/hiq-editor", version, platform, payloadSha256,
      dependencyNotices: { complete: true, missing: [] }, archive: { file: archiveName, rootDirectory: `hiq-editor-${version}-${payloadSha256.slice(0, 12)}-${platform}`, sha256: digest(bytes), bytes: bytes.length } };
    const manifestName = `hiq-editor-${platform}.manifest.json`; manifests.set(manifestName, manifest);
    files.push({ file: archiveName, bytes }, { file: manifestName, bytes: Buffer.from(JSON.stringify(manifest)) });
  }
  files.push({ file: "latest.json", bytes: Buffer.from(JSON.stringify({ schemaVersion: 1, version })) });
  for (const item of files) await writeFile(join(directory, item.file), item.bytes);
  await writeFile(join(directory, "checksums.txt"), `${files.map(item => `${digest(item.bytes)}  ${item.file}`).join("\n")}\n`);
  const arguments_ = [join(repository, "scripts/mirror-to-cdn.sh"), `v${version}`, "--artifacts", directory, "--dry-run"];
  const accepted = await run("bash", arguments_); assert.match(accepted.stdout, /Verified only; no upload/);
  const name = "hiq-editor-linux-x64.manifest.json", manifest = manifests.get(name)!;
  await writeFile(join(directory, name), JSON.stringify({ ...manifest, dependencyNotices: { complete: false, missing: [{ name: "buffers", version: "0.1.1", reason: "unverified permission" }] } }));
  await assert.rejects(run("bash", arguments_), error => String((error as { stderr?: string }).stderr).includes("Public distribution blocked by incomplete dependency notices"));
  await writeFile(join(directory, name), JSON.stringify(manifest));
  await writeFile(join(directory, "hiq-editor-linux-x64.tar.gz"), "corrupt");
  await assert.rejects(run("bash", arguments_), error => String((error as { stderr?: string }).stderr).includes("Archive integrity differs"));
});
