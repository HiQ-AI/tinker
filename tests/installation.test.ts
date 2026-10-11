import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { checkUpgrade, inspectBundle, installBundle, installSkill, installationStatus, runtimePlatform, uninstall, upgrade } from "../src/installation.js";

const run = promisify(execFile);
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const platform = runtimePlatform();
// Pure Linux fixtures deliberately implement only the native version handshake;
// actual Bun/CLI/MCP reception is a separate package check.
async function fixture(parent: string, version = "0.12.0-dev.1") {
  const directory = join(parent, `fixture-${version}`), ext = platform === "win32-x64" ? ".exe" : "";
  const contents: Record<string, string> = {
    [`bin/hiq-editor${ext}`]: `#!/bin/sh\nprintf '%s\\n' '${version}'\n`,
    [`bin/hiq-editor-mcp${ext}`]: "#!/bin/sh\nexit 0\n",
    "app/package.json": JSON.stringify({ name: "@hiq-ai/hiq-editor", version }),
    "app/package-lock.json": JSON.stringify({ name: "@hiq-ai/hiq-editor", version, lockfileVersion: 3 }),
    "app/assets/hiq-editor/SKILL.md": "---\nname: hiq-editor\ndescription: fixture\n---\nfixture\n",
    "LICENSE": "project license fixture", "NOTICE": "project notice fixture", "licenses/bun/LICENSE.md": "runtime license fixture", "INSTALL.md": "fixture complete native package",
  };
  contents["LICENSES.json"] = JSON.stringify({ schemaVersion: 1, dependencyNotices: { complete: true, missing: [] },
    files: ["LICENSE", "NOTICE", "licenses/bun/LICENSE.md"].map(file => ({ file, sha256: hash(contents[file]!), bytes: Buffer.byteLength(contents[file]!) })), dependencies: [] });
  const files = [];
  for (const [file, body] of Object.entries(contents)) {
    await mkdir(dirname(join(directory, file)), { recursive: true }); await writeFile(join(directory, file), body);
    files.push({ file, sha256: hash(body), bytes: Buffer.byteLength(body) });
  }
  for (const file of [`bin/hiq-editor${ext}`, `bin/hiq-editor-mcp${ext}`]) await chmod(join(directory, file), 0o755);
  files.sort((a, b) => a.file.localeCompare(b.file, "en"));
  const fingerprint = createHash("sha256"); for (const file of files) fingerprint.update(`${file.file}\0${file.sha256}\0${file.bytes}\n`);
  const manifest = { schemaVersion: 1, name: "@hiq-ai/hiq-editor", version, platform, payloadSha256: fingerprint.digest("hex"),
    executables: { cli: { file: `bin/hiq-editor${ext}`, sha256: hash(contents[`bin/hiq-editor${ext}`]!) }, mcp: { file: `bin/hiq-editor-mcp${ext}`, sha256: hash(contents[`bin/hiq-editor-mcp${ext}`]!) } },
    runtime: { name: "bun", version: "1.4.2", source: "https://github.com/oven-sh/bun/releases/tag/bun-v1.4.2", binarySha256: "0".repeat(64) },
    skill: { file: "app/assets/hiq-editor/SKILL.md", sha256: hash(contents["app/assets/hiq-editor/SKILL.md"]!) }, dependencyNotices: { complete: true, missing: [] }, files };
  await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
  return { directory, manifest, rootName: `hiq-editor-${version}-${manifest.payloadSha256.slice(0, 12)}-${platform}` };
}
async function isolated(t: { after(fn: () => Promise<void>): void }) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "editor-install-test-")));
  t.after(() => rm(parent, { recursive: true, force: true }));
  return { parent, home: join(parent, "home 用户"), root: join(parent, "managed root"), directory: join(parent, "commands 用户") };
}
async function stateFiles(home: string) {
  const credentials = join(home, ".config/hiq-editor/credentials.json"), shell = join(home, ".zshrc"), material = join(home, "workbook.xlsx");
  await mkdir(dirname(credentials), { recursive: true });
  for (const path of [credentials, shell, material]) await writeFile(path, "retained user bytes\n");
  return [credentials, shell, material];
}

test("complete installation registers both commands and three Skills, replay is idempotent, uninstall preserves user state", { skip: platform === "win32-x64" }, async t => {
  const options = await isolated(t), source = await fixture(options.parent), userFiles = await stateFiles(options.home);
  const result = await installBundle({ ...options, bundle: source.directory, agent: "all" });
  assert.equal(result.installed, true); assert.equal(result.replayed, false); assert.equal(result.skills.length, 3);
  const cli = join(options.directory, "hiq-editor"), mcp = join(options.directory, "hiq-editor-mcp");
  assert.equal((await run(cli, ["version"])).stdout.trim(), source.manifest.version);
  assert.equal(await realpath(mcp), join(options.root, "versions", source.rootName, "bin/hiq-editor-mcp"));
  assert.equal((await installationStatus(options)).registrations.filter(item => item.managed).length, 5);
  assert.equal((await installBundle({ ...options, bundle: source.directory, agent: "all" })).replayed, true);
  assert.equal((await readdir(join(options.root, "versions"))).length, 1);
  await assert.rejects(uninstall(options), { code: "CONFIRMATION_REQUIRED" });
  const removed = await uninstall({ ...options, yes: true }); assert.equal(removed.uninstalled, true);
  for (const path of userFiles) assert.equal(await readFile(path, "utf8"), "retained user bytes\n");
  assert.equal((await installationStatus(options)).managed, false);
  assert.deepEqual(await readdir(join(options.root, "versions")), []);
});

test("custom commands and Skills remain byte identical even with --yes; no registration leaks on conflict", { skip: platform === "win32-x64" }, async t => {
  const options = await isolated(t), source = await fixture(options.parent), custom = join(options.directory, "hiq-editor");
  await mkdir(options.directory, { recursive: true }); await writeFile(custom, "#!/bin/sh\necho 0.11.0\n"); await chmod(custom, 0o755);
  await assert.rejects(installBundle({ ...options, bundle: source.directory, agent: "none", yes: true }), { code: "REGISTRATION_CONFLICT" });
  assert.equal(await readFile(custom, "utf8"), "#!/bin/sh\necho 0.11.0\n");
  // Native-looking headers or a version claim are not proof of ownership.
  await writeFile(custom, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("custom native image claiming 0.11.0")]));
  await assert.rejects(installBundle({ ...options, bundle: source.directory, agent: "none", yes: true }), { code: "REGISTRATION_CONFLICT" });
  assert.equal((await readFile(custom)).subarray(4).toString(), "custom native image claiming 0.11.0");
  await rm(custom);
  const skill = join(options.home, ".agents/skills/hiq-editor/SKILL.md");
  await mkdir(dirname(skill), { recursive: true }); await writeFile(skill, "custom instructions\n");
  await assert.rejects(installBundle({ ...options, bundle: source.directory, agent: "codex", yes: true }), { code: "REGISTRATION_CONFLICT" });
  assert.equal(await readFile(skill, "utf8"), "custom instructions\n");
  assert.deepEqual(await readdir(options.directory), []);
  assert.equal((await installationStatus(options)).managed, false);
});

test("bootstrap release receipts must match the complete bundled receipt before installation", { skip: platform === "win32-x64" }, async t => {
  const options = await isolated(t), source = await fixture(options.parent);
  const releaseReceipt = join(options.parent, "release-manifest.json");
  const receipt = { ...source.manifest, archive: { file: `hiq-editor-${platform}.tar.gz`, rootDirectory: source.rootName, sha256: "0".repeat(64), bytes: 1 } };
  const request = { ...options, bundle: source.directory, agent: "none" as const, releaseReceipt };
  await writeFile(releaseReceipt, JSON.stringify({ ...receipt, version: "9.9.9" }));
  await assert.rejects(installBundle(request), { code: "INVALID_BUNDLE" });
  assert.equal((await installationStatus(options)).managed, false);
  // Matching version and payload are insufficient: provenance is also part of
  // the authoritative receipt, and must not be replaced by detached metadata.
  await writeFile(releaseReceipt, JSON.stringify({ ...receipt, source: { commit: "different-source" } }));
  await assert.rejects(installBundle(request), { code: "INVALID_BUNDLE" });
  assert.equal((await installationStatus(options)).managed, false);
  await writeFile(releaseReceipt, JSON.stringify(receipt));
  assert.equal((await installBundle(request)).version, source.manifest.version);
});

test("bundle checks reject missing or changed CLI/MCP/Skill/license and unknown user files without deleting them", async t => {
  const options = await isolated(t), source = await fixture(options.parent);
  assert.equal((await inspectBundle(source.directory)).version, source.manifest.version);
  for (const file of [source.manifest.executables.cli.file, source.manifest.executables.mcp.file, "app/assets/hiq-editor/SKILL.md", "LICENSE"]) {
    const path = join(source.directory, file), original = await readFile(path);
    await writeFile(path, "changed"); await assert.rejects(inspectBundle(source.directory), { code: "INVALID_BUNDLE" });
    await writeFile(path, original);
    await rename(path, `${path}.missing`); await assert.rejects(inspectBundle(source.directory), { code: "INVALID_BUNDLE" });
    await rename(`${path}.missing`, path);
  }
  const extra = join(source.directory, "user-workbook.xlsx"); await writeFile(extra, "user bytes");
  await assert.rejects(inspectBundle(source.directory), { code: "INVALID_BUNDLE" });
  assert.equal(await readFile(extra, "utf8"), "user bytes");
  await assert.rejects(inspectBundle(join(options.parent, "absent")), { code: "INVALID_BUNDLE" });
});

test("Skill copy is atomic and refuses changed or extra existing files", async t => {
  const options = await isolated(t), source = await fixture(options.parent), directory = join(options.home, "another-host/skills");
  const first = await installSkill({ directory, bundle: source.directory }); assert.equal(first.replayed, false);
  assert.equal((await installSkill({ directory, bundle: source.directory })).replayed, true);
  const extra = join(directory, "hiq-editor/notes.txt"); await writeFile(extra, "my own extra instructions");
  await assert.rejects(installSkill({ directory, bundle: source.directory }), { code: "REGISTRATION_CONFLICT" });
  assert.equal(await readFile(extra, "utf8"), "my own extra instructions");
  await writeFile(first.path, "custom instructions");
  await assert.rejects(installSkill({ directory, bundle: source.directory }), { code: "REGISTRATION_CONFLICT" });
  assert.equal(await readFile(first.path, "utf8"), "custom instructions");
  await assert.rejects(installSkill({ directory: "", bundle: source.directory }), { code: "INVALID_DIRECTORY" });
});

test("Skill installation rejects damaged or missing complete bundle sources without writing host files", async t => {
  const options = await isolated(t), source = await fixture(options.parent), directory = join(options.home, "another-host/skills");
  await writeFile(join(source.directory, "app/assets/hiq-editor/SKILL.md"), "damaged physical Skill");
  await assert.rejects(installSkill({ directory, bundle: source.directory }), { code: "INVALID_BUNDLE" });
  await assert.rejects(installSkill({ directory, bundle: join(options.parent, "missing-bundle") }), { code: "INVALID_BUNDLE" });
  await assert.rejects(lstat(directory), { code: "ENOENT" });
});

test("upgrade accepts native CRLF archive listings, switches current and its Skill, removes only old owned version", { skip: platform === "win32-x64" }, async t => {
  const options = await isolated(t), before = await fixture(options.parent), next = await fixture(options.parent, "0.12.0-dev.2");
  const userFiles = await stateFiles(options.home);
  await installBundle({ ...options, bundle: before.directory, agent: "codex" });
  await cp(next.directory, join(options.parent, next.rootName), { recursive: true });
  const archive = join(options.parent, "next.tar.gz"); await run("tar", ["-czf", archive, "-C", options.parent, next.rootName]);
  const bytes = await readFile(archive), receipt = { ...next.manifest, archive: { file: `hiq-editor-${platform}.tar.gz`, rootDirectory: next.rootName, bytes: bytes.length, sha256: hash(bytes) } };
  const fetchImpl = (async (url: string | URL | Request) => {
    const address = String(url);
    if (address.endsWith("/latest/latest.json")) return Response.json({ schemaVersion: 1, version: next.manifest.version });
    if (address.endsWith(".manifest.json")) return Response.json(receipt);
    if (address.endsWith(".tar.gz")) return new Response(bytes);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const request = { root: options.root, fetchImpl, source: "https://fixture.invalid/editor" };
  assert.equal((await checkUpgrade(request)).changeAvailable, true);
  await assert.rejects(upgrade(request), { code: "CONFIRMATION_REQUIRED" });
  // Real tar still writes/extracts the archive; this fixture emits its textual
  // listings with Windows CRLF and uses a Unicode temporary working directory.
  const tools = join(options.parent, "native archive tools"); await mkdir(tools);
  const tar = join(tools, "tar");
  await writeFile(tar, `#!${process.execPath}\nconst {spawnSync}=require('node:child_process');\nconst result=spawnSync('/usr/bin/tar',process.argv.slice(2),{encoding:'utf8'});\nif(result.error)throw result.error;\nprocess.stdout.write(result.stdout.replace(/\\r?\\n/g,'\\r\\n'));\nprocess.stderr.write(result.stderr);\nprocess.exit(result.status??1);\n`);
  await chmod(tar, 0o755);
  const originalEnvironment = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
  let upgraded;
  try {
    process.env.PATH = `${tools}${delimiter}${process.env.PATH ?? ""}`;
    process.env.TMPDIR = options.home;
    upgraded = await upgrade({ ...request, yes: true });
  } finally {
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  assert.equal(upgraded.upgraded, true);
  assert.equal((await run(join(options.directory, "hiq-editor"), ["version"])).stdout.trim(), next.manifest.version);
  assert.equal(await realpath(join(options.home, ".agents/skills/hiq-editor")), join(options.root, "versions", next.rootName, "app/assets/hiq-editor"));
  assert.deepEqual(await readdir(join(options.root, "versions")), [next.rootName]);
  assert.equal((await upgrade({ ...request, yes: true })).replayed, true);
  for (const path of userFiles) assert.equal(await readFile(path, "utf8"), "retained user bytes\n");
  assert.equal((await lstat(join(options.root, "current"))).isSymbolicLink(), true);
});

test("failed archive integrity leaves current and all registrations unchanged", { skip: platform === "win32-x64" }, async t => {
  const options = await isolated(t), before = await fixture(options.parent), next = await fixture(options.parent, "0.12.0-dev.2");
  await installBundle({ ...options, bundle: before.directory, agent: "all" });
  const original = await realpath(join(options.root, "current"));
  const receipt = { ...next.manifest, archive: { file: `hiq-editor-${platform}.tar.gz`, rootDirectory: next.rootName, sha256: "0".repeat(64), bytes: 1 } };
  const fetchImpl = (async (url: string | URL | Request) => String(url).endsWith(".tar.gz") ? new Response("bad archive") : String(url).endsWith("latest.json") ? Response.json({ schemaVersion: 1, version: next.manifest.version }) : Response.json(receipt)) as typeof fetch;
  await assert.rejects(upgrade({ root: options.root, fetchImpl, yes: true }), { code: "ARCHIVE_INTEGRITY" });
  assert.equal(await realpath(join(options.root, "current")), original);
  assert.equal((await installationStatus(options)).registrations.filter(item => item.managed).length, 5);
});

test("uninstall refuses changed owned payload before unlinking commands and preserves customized registration", { skip: platform === "win32-x64" }, async t => {
  const options = await isolated(t), source = await fixture(options.parent);
  await installBundle({ ...options, bundle: source.directory, agent: "codex" });
  const extra = join(await realpath(join(options.root, "current")), "personal.xlsx"); await writeFile(extra, "private workbook");
  await assert.rejects(uninstall({ ...options, yes: true }), { code: "INVALID_BUNDLE" });
  assert.equal(await readFile(extra, "utf8"), "private workbook");
  assert.equal((await lstat(join(options.directory, "hiq-editor"))).isSymbolicLink(), true);
  await rm(extra);
  const skill = join(options.home, ".agents/skills/hiq-editor"); await rm(skill); await mkdir(skill); await writeFile(join(skill, "SKILL.md"), "my custom replacement");
  const result = await uninstall({ ...options, yes: true });
  assert.deepEqual(result.preserved, [skill]); assert.equal(await readFile(join(skill, "SKILL.md"), "utf8"), "my custom replacement");
});

test("native version mismatch and foreign platform are refused before installation", { skip: platform === "win32-x64" }, async t => {
  const options = await isolated(t), source = await fixture(options.parent);
  const manifest = structuredClone(source.manifest); manifest.version = "0.12.0-dev.3";
  await writeFile(join(source.directory, "app/package.json"), JSON.stringify({ name: manifest.name, version: manifest.version }));
  const bytes = await readFile(join(source.directory, "app/package.json"));
  const record = manifest.files.find(item => item.file === "app/package.json")!; record.bytes = bytes.length; record.sha256 = hash(bytes);
  const digest = createHash("sha256"); for (const file of manifest.files) digest.update(`${file.file}\0${file.sha256}\0${file.bytes}\n`); manifest.payloadSha256 = digest.digest("hex");
  await writeFile(join(source.directory, "manifest.json"), JSON.stringify(manifest));
  await assert.rejects(installBundle({ ...options, bundle: source.directory, agent: "none" }), { code: "VERSION_MISMATCH" });
  await writeFile(join(source.directory, "manifest.json"), JSON.stringify({ ...source.manifest, platform: platform === "darwin-arm64" ? "linux-x64" : "darwin-arm64" }));
  await assert.rejects(inspectBundle(source.directory), { code: "INVALID_BUNDLE" });
});

test("archive links cannot escape a temporary upgrade bundle", { skip: platform === "win32-x64" }, async t => {
  const options = await isolated(t), before = await fixture(options.parent), next = await fixture(options.parent, "0.12.0-dev.2");
  await installBundle({ ...options, bundle: before.directory, agent: "none" });
  const named = join(options.parent, next.rootName); await mkdir(named); await symlink(options.home, join(named, "outside"));
  const archive = join(options.parent, "malicious.tar.gz"); await run("tar", ["-czf", archive, "-C", options.parent, next.rootName]);
  const bytes = await readFile(archive), receipt = { ...next.manifest, archive: { file: `hiq-editor-${platform}.tar.gz`, rootDirectory: next.rootName, sha256: hash(bytes), bytes: bytes.length } };
  const fetchImpl = (async (url: string | URL | Request) => String(url).endsWith(".tar.gz") ? new Response(bytes) : String(url).endsWith("latest.json") ? Response.json({ schemaVersion: 1, version: next.manifest.version }) : Response.json(receipt)) as typeof fetch;
  await assert.rejects(upgrade({ root: options.root, yes: true, fetchImpl }), { code: "INVALID_ARCHIVE" });
  assert.equal((await installationStatus(options)).current?.version, before.manifest.version);
});

test("broken or foreign current pointers remain explicit conflicts and are preserved", { skip: platform === "win32-x64" }, async t => {
  const options = await isolated(t);
  await mkdir(options.root, { recursive: true });
  const link = join(options.root, "current"), missing = join(options.parent, "missing-version");
  await symlink(missing, link);
  await assert.rejects(installationStatus(options), { code: "INSTALLATION_CONFLICT" });
  assert.equal((await lstat(link)).isSymbolicLink(), true);
  await rm(link); await writeFile(link, "custom user data");
  await assert.rejects(uninstall({ ...options, yes: true }), { code: "INSTALLATION_CONFLICT" });
  assert.equal(await readFile(link, "utf8"), "custom user data");
});
