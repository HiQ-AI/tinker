/** Complete native distribution and its owned command/Skill registrations.
 * User configuration, credentials and user files live outside managed versions.
 * This follows LCA's native bundle/current-pointer pattern without its Java,
 * Node migration or previous-version lifecycle.
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, realpathSync, unlinkSync } from "node:fs";
import { access, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep, toNamespacedPath } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { EditorClientError } from "./types.js";

declare const HIQ_EDITOR_STANDALONE: boolean;
export const standalone = typeof HIQ_EDITOR_STANDALONE !== "undefined" && HIQ_EDITOR_STANDALONE;
// Real files remain beside the compiled image. On Windows the lifecycle helper
// links app/ from a temporary image back to the actual complete bundle.
const packageDirectory = standalone
  ? (() => { const app = join(dirname(dirname(realpathSync(process.execPath))), "app");
      try { return realpathSync(app); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return app; throw error; } })()
  : fileURLToPath(new URL("..", import.meta.url));
export const bundleDirectory = standalone ? dirname(packageDirectory) : packageDirectory;
export const assetDirectory = join(packageDirectory, "assets");
export const supportedPlatforms = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64"] as const;
export const installationAgent = z.enum(["auto", "codex", "claude-code", "workbuddy", "both", "all", "none"]);
export type InstallationAgent = z.infer<typeof installationAgent>;
export const downloadBase = "https://download.hiq.earth/cli/hiq-editor";
export const releaseVersion = z.string().regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const payloadFile = z.object({ file: z.string().min(1), sha256: digest, bytes: z.number().int().nonnegative() }).strict();
const executable = z.object({ file: z.string(), sha256: digest }).strict();
const noticeStatus = z.object({ complete: z.boolean(), missing: z.array(z.object({ name: z.string().min(1), version: z.string().min(1), reason: z.string().min(1) }).strict()) }).strict();
const receiptSchema = z.object({
  schemaVersion: z.literal(1), name: z.literal("@hiq-ai/hiq-editor"), version: releaseVersion,
  platform: z.enum(supportedPlatforms), payloadSha256: digest,
  executables: z.object({ cli: executable, mcp: executable }).strict(),
  runtime: z.object({ name: z.literal("bun"), version: z.literal("1.4.2"), source: z.string().url(), binarySha256: digest }).strict(),
  skill: z.object({ file: z.literal("app/assets/hiq-editor/SKILL.md"), sha256: digest }).strict(),
  dependencyNotices: noticeStatus,
  files: z.array(payloadFile).min(1),
}).passthrough();
const releaseSchema = receiptSchema.extend({ archive: z.object({ file: z.string(), rootDirectory: z.string(), sha256: digest, bytes: z.number().int().positive() }).strict() });
type Receipt = z.infer<typeof receiptSchema>;
export interface BundleInfo { directory: string; version: string; platform: typeof supportedPlatforms[number]; rootName: string; receipt: Receipt }
export interface InstallationOptions { root?: string; directory?: string; home?: string; bundle?: string; releaseReceipt?: string; agent?: InstallationAgent; yes?: boolean }
export interface ReleaseOptions { root?: string; source?: string; fetchImpl?: typeof fetch; version?: string; yes?: boolean; signal?: AbortSignal }
const execute = promisify(execFile);
const skillRelative = "app/assets/hiq-editor";
const windowsRuntimeLink = ".hiq-editor-runtime";
export const commandFile = process.platform === "win32" ? "hiq-editor.cmd" : "hiq-editor";
export const mcpCommandFile = process.platform === "win32" ? "hiq-editor-mcp.cmd" : "hiq-editor-mcp";

export class InstallationError extends EditorClientError {
  constructor(code: string, message: string, public readonly details?: Record<string, unknown>) {
    super("config", message, code); this.name = "InstallationError";
  }
}
export function runtimePlatform(): typeof supportedPlatforms[number] {
  const platform = `${process.platform}-${process.arch}`;
  if (!(supportedPlatforms as readonly string[]).includes(platform)) throw new InstallationError("UNSUPPORTED_PLATFORM", `No native release is available for ${platform}`);
  return platform as typeof supportedPlatforms[number];
}
export function defaultInstallationRoot(home = homedir()) {
  return standalone && basename(dirname(bundleDirectory)) === "versions" ? dirname(dirname(bundleDirectory)) : join(home, ".local/share/hiq-editor/runtime");
}
function directory(value: string | undefined, fallback: string) {
  if (value !== undefined && !value.trim()) throw new InstallationError("INVALID_DIRECTORY", "Installation directories must not be blank");
  return resolve(value ?? fallback);
}
async function entry(path: string) {
  try { return await lstat(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
function sha256(bytes: Uint8Array) { return createHash("sha256").update(bytes).digest("hex"); }
function fingerprint(files: z.infer<typeof payloadFile>[]) {
  const hash = createHash("sha256");
  for (const item of [...files].sort((a, b) => a.file.localeCompare(b.file, "en"))) hash.update(`${item.file}\0${item.sha256}\0${item.bytes}\n`);
  return hash.digest("hex");
}
function safeFile(file: string) {
  return !file.includes("\\") && !file.startsWith("/") && file.split("/").every(part => part && part !== "." && part !== ".." && !part.startsWith(".env")) && !/[\r\n\0]/.test(file);
}
/** One complete manifest contract. Missing, extra or changed payloads fail closed. */
export async function inspectBundle(path = bundleDirectory): Promise<BundleInfo> {
  let root = resolve(path);
  try {
    root = await realpath(path);
    if (!(await lstat(join(root, "manifest.json"))).isFile()) throw new Error("manifest.json must be a regular file");
    const receipt = receiptSchema.parse(JSON.parse(await readFile(join(root, "manifest.json"), "utf8")));
    if (receipt.dependencyNotices.complete !== (receipt.dependencyNotices.missing.length === 0)) throw new Error("Dependency notice status is inconsistent");
    if (receipt.platform !== runtimePlatform()) throw new Error("Bundle targets a different operating system or architecture");
    const ext = receipt.platform === "win32-x64" ? ".exe" : "";
    if (receipt.executables.cli.file !== `bin/hiq-editor${ext}` || receipt.executables.mcp.file !== `bin/hiq-editor-mcp${ext}`) throw new Error("Executable paths differ from this platform's contract");
    const files = new Map(receipt.files.map(item => [item.file, item]));
    if (files.size !== receipt.files.length || receipt.files.some(item => !safeFile(item.file) || item.file === "manifest.json")) throw new Error("Payload inventory has duplicate or invalid paths");
    const observed: z.infer<typeof payloadFile>[] = [];
    async function visit(folder: string, prefix = "") {
      for (const item of await readdir(folder, { withFileTypes: true })) {
        const file = prefix ? `${prefix}/${item.name}` : item.name;
        if (file === "manifest.json") continue;
        if (!safeFile(file)) throw new Error(`Unsupported payload path: ${file}`);
        if (item.isDirectory()) {
          if (![...files.keys()].some(value => value.startsWith(`${file}/`))) throw new Error(`Unrecorded directory was preserved: ${file}`);
          await visit(join(folder, item.name), file);
        } else if (item.isFile()) {
          const bytes = await readFile(join(folder, item.name)), declared = files.get(file);
          if (!declared || declared.bytes !== bytes.length || declared.sha256 !== sha256(bytes)) throw new Error(`Unrecorded or changed file was preserved: ${file}`);
          observed.push({ file, bytes: bytes.length, sha256: declared.sha256 });
        } else throw new Error(`Unsupported payload entry was preserved: ${file}`);
      }
    }
    await visit(root);
    if (observed.length !== files.size || fingerprint(observed) !== receipt.payloadSha256) throw new Error("Bundle is missing a declared file or has a different payload digest");
    for (const name of ["app/package.json", "app/package-lock.json", "LICENSE", "NOTICE", "LICENSES.json", "licenses/bun/LICENSE.md", "INSTALL.md", receipt.skill.file, receipt.executables.cli.file, receipt.executables.mcp.file])
      if (!files.has(name)) throw new Error(`Required component is absent from inventory: ${name}`);
    const licenses = z.object({ schemaVersion: z.literal(1), dependencyNotices: noticeStatus, files: z.array(payloadFile), dependencies: z.array(z.unknown()) }).strict()
      .parse(JSON.parse(await readFile(join(root, "LICENSES.json"), "utf8")));
    if (JSON.stringify(licenses.dependencyNotices) !== JSON.stringify(receipt.dependencyNotices)) throw new Error("License notice status differs from bundle receipt");
    const licenseFiles = observed.filter(item => item.file.startsWith("licenses/") || ["LICENSE", "NOTICE"].includes(item.file));
    if (fingerprint(licenseFiles) !== fingerprint(licenses.files)) throw new Error("License inventory differs from bundle payload");
    const metadata = JSON.parse(await readFile(join(root, "app/package.json"), "utf8"));
    if (metadata.name !== receipt.name || metadata.version !== receipt.version) throw new Error("Package metadata differs from bundle version");
    for (const item of [receipt.executables.cli, receipt.executables.mcp, receipt.skill]) if (files.get(item.file)?.sha256 !== item.sha256) throw new Error(`Component differs from inventory: ${item.file}`);
    await Promise.all([receipt.executables.cli, receipt.executables.mcp].map(item => access(join(root, item.file), constants.X_OK)));
    return { directory: root, platform: receipt.platform, version: receipt.version, receipt,
      rootName: `hiq-editor-${receipt.version}-${receipt.payloadSha256.slice(0, 12)}-${receipt.platform}` };
  } catch (cause) {
    throw new InstallationError("INVALID_BUNDLE", `Complete native bundle verification failed: ${cause instanceof Error ? cause.message : String(cause)}`, { directory: root });
  }
}
async function current(root: string) {
  const path = join(root, "current"), info = await entry(path);
  if (!info) return null;
  if (!info.isSymbolicLink()) throw new InstallationError("INSTALLATION_CONFLICT", `${path} is not a managed current link; it was preserved`);
  try {
    const target = await realpath(path);
    if (dirname(target) !== await realpath(join(root, "versions"))) throw new InstallationError("INSTALLATION_CONFLICT", "Current link points outside its versions directory; it was preserved");
    const bundle = await inspectBundle(target);
    if (basename(target) !== bundle.rootName) throw new InstallationError("INVALID_BUNDLE", "Managed version directory differs from its receipt");
    return bundle;
  } catch (cause) {
    if (cause instanceof InstallationError) throw cause;
    throw new InstallationError("INSTALLATION_CONFLICT", `Managed current link cannot be resolved and was preserved: ${String(cause)}`);
  }
}
async function replaceLink(path: string, target: string, kind: "dir" | "file" = "dir") {
  const temporary = `${path}.tmp-${randomUUID()}`, backup = `${path}.old-${randomUUID()}`;
  let saved = false;
  try {
    await symlink(target, temporary, process.platform === "win32" && kind === "dir" ? "junction" : kind);
    if (process.platform === "win32" && await entry(path)) { await rename(path, backup); saved = true; }
    try { await rename(temporary, path); } catch (cause) { if (saved) await rename(backup, path); throw cause; }
    if (saved) await rm(backup, { recursive: true, force: true });
  } finally { await rm(temporary, { force: true, recursive: true }); }
}
function samePath(a: string, b: string) { return process.platform === "win32" ? toNamespacedPath(a).toLowerCase() === toNamespacedPath(b).toLowerCase() : a === b; }
function windowsShim(mcp = false) {
  return mcp ? `@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%~dp0${windowsRuntimeLink}\\hiq-editor-mcp.exe" %*\r\n`
    : `@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n(goto) 2>nul & "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0${windowsRuntimeLink}\\runtime-lifecycle.ps1" %*\r\n`;
}
async function matches(path: string, target: string): Promise<boolean> {
  const info = await entry(path);
  if (!info) return false;
  if (process.platform === "win32" && [commandFile, mcpCommandFile].includes(basename(path))) return info.isFile() && await readFile(path, "utf8") === windowsShim(basename(path) === mcpCommandFile)
    && await matches(join(dirname(path), windowsRuntimeLink), dirname(target));
  return info.isSymbolicLink() && samePath(resolve(dirname(path), await readlink(path)), target);
}
async function selectedSkills(agent: InstallationAgent, home: string) {
  const paths = { codex: join(home, ".agents/skills/hiq-editor"), "claude-code": join(home, ".claude/skills/hiq-editor"), workbuddy: join(home, ".workbuddy/skills/hiq-editor") };
  if (agent === "none") return [];
  if (agent === "all") return Object.values(paths);
  if (agent === "both") return [paths.codex, paths["claude-code"]];
  if (agent !== "auto") return [paths[agent]];
  const found: string[] = [];
  for (const [host, marker] of [["codex", ".codex"], ["claude-code", ".claude"], ["workbuddy", ".workbuddy"]] as const) if (await entry(join(home, marker))) found.push(paths[host]);
  return found.length ? found : [paths.codex];
}
async function withLock<T>(root: string, work: () => Promise<T>) {
  await mkdir(root, { recursive: true });
  const path = join(root, ".install-lock");
  let handle;
  try { handle = await open(path, "wx", 0o600); } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") throw new InstallationError("INSTALLATION_BUSY", `Another installation is active. Verify it has exited before removing ${path}`);
    if ((cause as NodeJS.ErrnoException).code === "EACCES") throw new InstallationError("INSTALLATION_PERMISSION_DENIED", `Write access denied for the installation lock in ${root}. Run installation --json to inspect the installation; include --install-root if you specified a custom root. For a system-managed installation, contact its maintainer; otherwise use a user-writable installation. See https://download.hiq.earth/cli/hiq-editor/install.md`);
    throw cause;
  }
  const cleanup = () => { try { unlinkSync(path); } catch { /* Only this operation's exclusive lock. */ } };
  process.once("exit", cleanup);
  try { await handle.writeFile(`${process.pid}\n`); return await work(); }
  finally { process.removeListener("exit", cleanup); await handle.close(); await rm(path, { force: true }); }
}
async function retain(root: string, bundle: BundleInfo) {
  const versions = join(root, "versions"), destination = join(versions, bundle.rootName);
  await mkdir(versions, { recursive: true });
  if (await entry(destination)) return inspectBundle(destination);
  const temporary = join(versions, `.prepare-${randomUUID()}`);
  try {
    await cp(bundle.directory, temporary, { recursive: true, force: false, errorOnExist: true });
    const copied = await inspectBundle(temporary);
    if (copied.receipt.payloadSha256 !== bundle.receipt.payloadSha256) throw new InstallationError("INVALID_BUNDLE", "Bundle changed during installation");
    await rename(temporary, destination);
    return { ...copied, directory: destination };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
async function verifyVersion(bundle: BundleInfo) {
  try {
    const observed = await execute(join(bundle.directory, bundle.receipt.executables.cli.file), ["version"], { timeout: 30_000, maxBuffer: 4096 });
    if (observed.stdout.trim() !== bundle.version) throw new Error("Executable reports a different version");
  } catch (cause) { throw new InstallationError("VERSION_MISMATCH", `Native executable verification failed: ${String(cause)}`); }
}
async function retained(root: string, keep?: string) {
  const versions = join(root, "versions"), result: BundleInfo[] = [];
  if (!await entry(versions)) return result;
  for (const item of await readdir(versions, { withFileTypes: true })) {
    if (!item.name.startsWith("hiq-editor-")) continue;
    const path = join(versions, item.name);
    if (!item.isDirectory()) throw new InstallationError("INSTALLATION_CONFLICT", `Unexpected version entry was preserved: ${path}`);
    const bundle = await inspectBundle(path);
    if (item.name !== bundle.rootName) throw new InstallationError("INSTALLATION_CONFLICT", `Unrecognized version directory was preserved: ${path}`);
    if (keep && samePath(bundle.directory, await realpath(keep))) continue;
    if (process.platform === "win32" && (await realpath(process.execPath)).toLowerCase().startsWith(`${bundle.directory.toLowerCase()}${sep}`)) throw new InstallationError("WINDOWS_LAUNCHER_REQUIRED", "Use the installed hiq-editor.cmd entry to release the running executable before cleanup");
    result.push(bundle);
  }
  return result;
}
async function removeBundles(bundles: BundleInfo[]) {
  const removed: string[] = [];
  try { for (const bundle of bundles) { await rm(bundle.directory, { recursive: true }); removed.push(bundle.directory); } }
  catch (cause) { throw new InstallationError("INSTALLATION_CLEANUP_INCOMPLETE", `Installation switch completed but payload removal failed: ${String(cause)}`, { removed, pending: bundles.filter(item => !removed.includes(item.directory)).map(item => item.directory) }); }
  return removed;
}
interface Registration { path: string; target: string; kind: "command" | "directory"; legacy?: boolean }
function registrations(root: string, directory: string, skills: string[]): Registration[] {
  return [
    ...(process.platform === "win32" ? [{ path: join(directory, windowsRuntimeLink), target: join(root, "current/bin"), kind: "directory" as const }] : []),
    ...[commandFile, mcpCommandFile].map(name => ({ path: join(directory, name), target: join(root, "current/bin", name), kind: "command" as const })),
    ...skills.map(path => ({ path, target: join(root, "current", skillRelative), kind: "directory" as const })),
  ];
}
async function recognizedLegacy(path: string) {
  const info = await entry(path);
  if (!info?.isFile()) return false;
  // These exact images were extracted from all five v0.11.0 public archives
  // after checking each archive against its published checksums.txt. Do not
  // execute a different user's command to guess ownership from version text.
  // Source: https://download.hiq.earth/cli/hiq-editor/releases/v0.11.0/
  const published = {
    "darwin-arm64": "0a44dc1b571120d4f17c2769c41e9e7736f0c90af783b6b4a2c074bd9d928dc3",
    "darwin-x64": "1555c2e226df5a1414a4a79c2064fc5f1c73c1d9d3e7668739019c70bc49abe6",
    "linux-arm64": "cc0b3c6302c91a31ec17bacc263864f2665a7afeb700e44e7c02e26a6436339a",
    "linux-x64": "02f358b614622bdce52d5dc0b19b233624ce3d020994544c957d23a4503b351e",
    "win32-x64": "14ef3e05e78fee0681fb22c3f2811723a21d10c840d38f216eed3aa6c316d39f",
  };
  return sha256(await readFile(path)) === published[runtimePlatform()];
}
async function verifyRegistrations(items: Registration[], yes = false) {
  for (const item of items) {
    if (!await entry(item.path) || await matches(item.path, item.target)) continue;
    if (item.kind === "command" && basename(item.path) === commandFile && await recognizedLegacy(item.path)) {
      if (!yes) throw new InstallationError("LEGACY_REPLACEMENT_REQUIRES_YES", "A 0.11.0 single-binary Editor CLI exists. --yes explicitly replaces only that program, preserving all credentials and user configuration");
      item.legacy = true; continue;
    }
    throw new InstallationError("REGISTRATION_CONFLICT", `A different command, runtime link or customized Skill exists at ${item.path}; it was preserved. Select another directory or resolve it explicitly`);
  }
}
async function writeRegistration(item: Registration) {
  if (process.platform !== "win32" || item.kind !== "command") return replaceLink(item.path, item.target, item.kind === "command" ? "file" : "dir");
  await writeFile(item.path, windowsShim(basename(item.path) === mcpCommandFile), { flag: "wx" });
}
function verifyReleaseBundle(bundle: BundleInfo, manifest: z.infer<typeof releaseSchema>) {
  // Archive metadata belongs to transport; everything else must be the same
  // complete receipt verified from the physical bundle by this native runtime.
  const { archive: _archive, ...receipt } = manifest;
  if (JSON.stringify(bundle.receipt) !== JSON.stringify(receipt)) throw new InstallationError("INVALID_BUNDLE", "Extracted bundle differs from its release receipt");
}
export async function installBundle(options: InstallationOptions = {}) {
  const home = options.home ?? homedir(), root = directory(options.root, defaultInstallationRoot(home));
  const commands = directory(options.directory, join(home, ".local/bin"));
  const source = await inspectBundle(options.bundle ?? bundleDirectory);
  if (options.releaseReceipt !== undefined) {
    let manifest;
    try { manifest = releaseSchema.parse(JSON.parse(await readFile(options.releaseReceipt, "utf8"))); }
    catch (cause) { throw new InstallationError("INVALID_RELEASE", `Invalid native release receipt: ${String(cause)}`); }
    verifyReleaseBundle(source, manifest);
  }
  await verifyVersion(source);
  return withLock(root, async () => {
    const before = await current(root);
    const items = registrations(root, commands, await selectedSkills(installationAgent.parse(options.agent ?? "auto"), home));
    await verifyRegistrations(items, options.yes);
    // Windows' former single binary uses .exe, while this version registers .cmd.
    const legacyWindows = process.platform === "win32" ? join(commands, "hiq-editor.exe") : null;
    if (legacyWindows && await entry(legacyWindows)) {
      if (!await recognizedLegacy(legacyWindows)) throw new InstallationError("REGISTRATION_CONFLICT", `A different executable exists at ${legacyWindows}; it was preserved`);
      if (!options.yes) throw new InstallationError("LEGACY_REPLACEMENT_REQUIRES_YES", "--yes explicitly replaces the 0.11.0 single binary only; credentials and configuration are preserved");
    }
    const next = await retain(root, source), obsolete = await retained(root, next.directory);
    const created: Registration[] = [], backups: { path: string; backup: string }[] = [];
    const backupRoot = join(root, "registration-backups", randomUUID());
    try {
      for (const item of items) {
        if (await matches(item.path, item.target)) continue;
        await mkdir(dirname(item.path), { recursive: true });
        if (item.legacy) { await mkdir(backupRoot, { recursive: true }); const backup = join(backupRoot, basename(item.path)); await rename(item.path, backup); backups.push({ path: item.path, backup }); }
        await writeRegistration(item); created.push(item);
      }
      if (legacyWindows && await entry(legacyWindows)) { await mkdir(backupRoot, { recursive: true }); const backup = join(backupRoot, "hiq-editor.exe"); await rename(legacyWindows, backup); backups.push({ path: legacyWindows, backup }); }
      await replaceLink(join(root, "current"), next.directory);
    } catch (cause) {
      for (const item of created.reverse()) await unlink(item.path);
      for (const item of backups.reverse()) await rename(item.backup, item.path);
      if (before) await replaceLink(join(root, "current"), before.directory);
      throw cause;
    }
    const removed = await removeBundles(obsolete);
    return { installed: true, replayed: before?.directory === next.directory, root, version: next.version, dependencyNotices: next.receipt.dependencyNotices,
      commandPath: join(commands, commandFile), mcpCommandPath: join(commands, mcpCommandFile),
      skills: items.filter(item => item.path.endsWith(`${sep}hiq-editor`) && item.kind === "directory").map(item => item.path), removed,
      ...(backups.length ? { legacyProgramBackup: backupRoot } : {}),
      pathConfigured: (process.env.PATH ?? "").split(delimiter).some(value => samePath(resolve(value), commands)),
      next: "Open a new host session and run doctor --offline, then doctor for Editor access. Existing credentials are reused; run login only if you need to sign in." };
  });
}
/** An explicit copy is useful for other native Skill hosts. Never merge edits. */
export async function installSkill(options: { directory: string; bundle?: string }) {
  const source = options.bundle !== undefined || standalone
    ? join((await inspectBundle(options.bundle ?? bundleDirectory)).directory, skillRelative)
    : join(packageDirectory, "assets/hiq-editor");
  const parent = directory(options.directory, ""), target = join(parent, "hiq-editor");
  async function skillFiles(path: string): Promise<{ file: string; bytes: Buffer }[]> {
    const files: { file: string; bytes: Buffer }[] = [];
    async function visit(folder: string, prefix = "") {
      for (const item of await readdir(folder, { withFileTypes: true })) {
        const file = prefix ? `${prefix}/${item.name}` : item.name;
        if (!safeFile(file)) throw new InstallationError("INVALID_SKILL", `Unsupported Skill entry: ${file}`);
        if (item.isDirectory()) await visit(join(folder, item.name), file);
        else if (item.isFile()) files.push({ file, bytes: await readFile(join(folder, item.name)) });
        else throw new InstallationError("REGISTRATION_CONFLICT", "A Skill link or unsupported entry was preserved");
      }
    }
    await visit(path); return files.sort((a, b) => a.file.localeCompare(b.file, "en"));
  }
  const expected = await skillFiles(source);
  if (!expected.some(item => item.file === "SKILL.md")) throw new InstallationError("INVALID_SKILL", "The source Skill is missing SKILL.md");
  if (await entry(target)) {
    if (!(await lstat(target)).isDirectory()) throw new InstallationError("REGISTRATION_CONFLICT", `Existing Skill registration was preserved: ${target}`);
    const existing = await skillFiles(target);
    if (existing.length !== expected.length || existing.some((item, index) => item.file !== expected[index]!.file || !item.bytes.equals(expected[index]!.bytes))) throw new InstallationError("REGISTRATION_CONFLICT", `Customized Skill was preserved: ${target}`);
    return { installed: true, replayed: true, path: join(target, "SKILL.md") };
  }
  await mkdir(parent, { recursive: true });
  const temporary = join(parent, `.hiq-editor-${randomUUID()}`);
  try { await cp(source, temporary, { recursive: true, force: false, errorOnExist: true }); await rename(temporary, target); }
  finally { await rm(temporary, { recursive: true, force: true }); }
  return { installed: true, replayed: false, path: join(target, "SKILL.md") };
}
export async function installationStatus(options: Pick<InstallationOptions, "root" | "directory" | "home"> = {}) {
  const home = options.home ?? homedir(), root = directory(options.root, defaultInstallationRoot(home)), commands = directory(options.directory, join(home, ".local/bin"));
  const installed = await current(root);
  const items = registrations(root, commands, await selectedSkills("all", home));
  return { managed: Boolean(installed), root, current: installed ? { version: installed.version, directory: installed.directory } : null,
    registrations: await Promise.all(items.map(async item => ({ path: item.path, exists: Boolean(await entry(item.path)), managed: Boolean(installed && await matches(item.path, item.target)) }))) };
}
export async function uninstall(options: InstallationOptions = {}) {
  if (!options.yes) throw new InstallationError("CONFIRMATION_REQUIRED", "Uninstall requires --yes; it removes owned programs and Skills while preserving all user configuration, credentials and files");
  const home = options.home ?? homedir(), root = directory(options.root, defaultInstallationRoot(home)), commands = directory(options.directory, join(home, ".local/bin"));
  return withLock(root, async () => {
    await current(root);
    const bundles = await retained(root), items = registrations(root, commands, await selectedSkills("all", home));
    const owned: Registration[] = [], preserved: string[] = [];
    for (const item of items) if (await entry(item.path)) { if (await matches(item.path, item.target)) owned.push(item); else preserved.push(item.path); }
    // Preflight complete contents before unlinking anything. Changed resources
    // and unrecorded user files block deletion instead of being silently removed.
    for (const item of owned) await unlink(item.path);
    if (await entry(join(root, "current"))) await unlink(join(root, "current"));
    const removed = await removeBundles(bundles);
    return { uninstalled: true, root, removed: [...owned.map(item => item.path), ...removed], preserved,
      preservedUserState: "Credentials, endpoint configuration, user files, custom Skills/commands and legacy program backups" };
  });
}
async function release(options: ReleaseOptions) {
  const source = (options.source ?? downloadBase).replace(/\/+$/, ""), fetchImpl = options.fetchImpl ?? fetch;
  const read = async (url: string) => {
    const response = await fetchImpl(url, { signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(options.signal ? [options.signal] : [])]) });
    if (!response.ok) throw new InstallationError("DOWNLOAD_FAILED", `Release metadata returned HTTP ${response.status}`);
    return response.json();
  };
  try {
    const version = options.version === undefined ? z.object({ schemaVersion: z.literal(1), version: releaseVersion }).strict().parse(await read(`${source}/latest/latest.json`)).version : releaseVersion.parse(options.version);
    const platform = runtimePlatform(), location = `${source}/releases/v${version}`;
    const manifest = releaseSchema.parse(await read(`${location}/hiq-editor-${platform}.manifest.json`));
    const rootName = `hiq-editor-${version}-${manifest.payloadSha256.slice(0, 12)}-${platform}`;
    if (manifest.version !== version || manifest.platform !== platform || manifest.archive.rootDirectory !== rootName || manifest.archive.file !== `hiq-editor-${platform}.tar.gz`) throw new Error("Release version, platform or archive identity differs from the request");
    return { manifest, archiveURL: `${location}/${manifest.archive.file}` };
  } catch (cause) { if (cause instanceof InstallationError) throw cause; throw new InstallationError("INVALID_RELEASE", `Invalid native release receipt: ${String(cause)}`); }
}
export async function checkUpgrade(options: ReleaseOptions = {}) {
  const installed = await current(directory(options.root, defaultInstallationRoot())), target = await release(options);
  return { currentVersion: installed?.version ?? null, targetVersion: target.manifest.version, changeAvailable: installed?.receipt.payloadSha256 !== target.manifest.payloadSha256,
    archiveURL: target.archiveURL, bytes: target.manifest.archive.bytes, sha256: target.manifest.archive.sha256, dependencyNotices: target.manifest.dependencyNotices };
}
export async function upgrade(options: ReleaseOptions = {}) {
  if (!options.yes) throw new InstallationError("CONFIRMATION_REQUIRED", "Upgrade requires --yes; inspect the complete target first with upgrade --check");
  const root = directory(options.root, defaultInstallationRoot()), installed = await current(root);
  if (!installed) throw new InstallationError("MANAGED_INSTALL_REQUIRED", "Install the complete native bundle once before using upgrade");
  const target = await release(options);
  if (installed.receipt.payloadSha256 === target.manifest.payloadSha256) return { upgraded: false, replayed: true, version: installed.version };
  const temporary = await mkdtemp(join(tmpdir(), "hiq-editor-upgrade-"));
  try {
    const response = await (options.fetchImpl ?? fetch)(target.archiveURL, { signal: AbortSignal.any([AbortSignal.timeout(300_000), ...(options.signal ? [options.signal] : [])]) });
    if (!response.ok) throw new InstallationError("DOWNLOAD_FAILED", `Archive download returned HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== target.manifest.archive.bytes || sha256(bytes) !== target.manifest.archive.sha256) throw new InstallationError("ARCHIVE_INTEGRITY", "Downloaded archive length or SHA-256 differs from the release receipt");
    const archiveFile = "archive.tar.gz";
    const archive = join(temporary, archiveFile); await writeFile(archive, bytes);
    const top = target.manifest.archive.rootDirectory;
    // Keep Unicode temporary paths in the native working-directory parameter,
    // rather than tar's argv; Windows tar can otherwise receive question marks.
    const tarOptions = { cwd: temporary, maxBuffer: 8 * 1024 * 1024 };
    const [listing, types] = await Promise.all([execute("tar", ["-tzf", archiveFile], tarOptions), execute("tar", ["-tvzf", archiveFile], tarOptions)]);
    if (types.stdout.trim().split(/\r?\n/u).some(line => !["-", "d"].includes(line[0] ?? ""))) throw new InstallationError("INVALID_ARCHIVE", "Archive links or unsupported entries are not accepted");
    for (const name of listing.stdout.trim().split(/\r?\n/u)) if (!(name === top || name === `${top}/` || name.startsWith(`${top}/`)) || !safeFile(name.replace(/\/$/, ""))) throw new InstallationError("INVALID_ARCHIVE", `Archive entry is outside its declared complete bundle: ${JSON.stringify(name)}`);
    await execute("tar", ["-xzf", archiveFile], { cwd: temporary });
    const source = await inspectBundle(join(temporary, top));
    verifyReleaseBundle(source, target.manifest);
    await verifyVersion(source);
    return await withLock(root, async () => {
      const before = await current(root);
      if (!before) throw new InstallationError("MANAGED_INSTALL_REQUIRED", "Managed installation no longer exists");
      const next = await retain(root, source), obsolete = await retained(root, next.directory);
      await replaceLink(join(root, "current"), next.directory);
      const removed = await removeBundles(obsolete);
      return { upgraded: true, version: next.version, previousVersion: before.version, removed };
    });
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
