#!/usr/bin/env node
/** Subprocess-friendly agent CLI over Editor's native APISIX API. */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import yargs from "yargs";
import type { ArgumentsCamelCase } from "yargs";
import { commandCatalog, errorSchema, executeCommand, setCommandTelemetrySink, type CommandResult } from "./commands.js";
import { loadConfig } from "./config.js";
import { createEditorTransport, DEFAULT_API_URL } from "./apiClient.js";
import { createEditorOperations } from "./operations.js";
import { registerDomainCommands, commandAlias, firstSentence, schemaToOptions, type CatalogCommand } from "./commandOptions.js";
import {
  TELEMETRY_SEND_FLAG,
  authStateFromCredential,
  createTelemetrySession,
  runTelemetrySender,
  type TelemetrySession,
} from "./telemetry.js";
import { EditorClientError, exitCodeFor } from "./types.js";
import { VERSION } from "./version.js";

let jsonMode = process.argv.slice(2).includes("--json");
let exiting = false;
let telemetry: TelemetrySession | undefined;

function emitError(error: unknown): void {
  if (exiting) return;
  exiting = true;
  const code = exitCodeFor(error);
  const normalized = error instanceof EditorClientError
    ? { kind: error.kind, code: error.code ?? null, message: error.message, ...(error.data ? { data: error.data } : {}) }
    : { kind: "unknown", code: null, message: error instanceof Error ? error.message : String(error) };
  process.stderr.write(jsonMode
    ? `${JSON.stringify({ ok: false, ...normalized })}\n`
    : `[${normalized.kind}${normalized.code ? `:${normalized.code}` : ""}] ${normalized.message}\n${
      error instanceof EditorClientError && Array.isArray(error.data?.next) ? error.data.next.map((line) => `next: ${String(line)}\n`).join("") : ""}`);
  if (!telemetry?.enabled) process.exit(code);
  void telemetry.flush(code, error).finally(() => process.exit(code));
}

function catalog(): CatalogCommand[] {
  return commandCatalog().map((command) => ({
    name: command.name,
    description: command.description,
    inputSchema: command.inputSchema,
    outputSchema: command.outputSchema,
    readOnly: command.readOnly,
    example: command.example,
  }));
}

function emitResult(name: string, result: CommandResult): void {
  process.stdout.write(jsonMode
    ? `${JSON.stringify({ ok: true, command: name, text: result.text, data: result.data })}\n`
    : `${result.text}\n`);
}

async function invoke(name: string, args: Record<string, unknown>): Promise<void> {
  emitResult(name, await executeCommand(name, name === "process_show" ? { full: false, ...args } : args));
}

function authenticatedTransport(config: Awaited<ReturnType<typeof loadConfig>>) {
  telemetry?.recordAuth(authStateFromCredential(config.credential), config.apiUrl);
  if (!config.credential) {
    throw new EditorClientError("config", "No credential. Set TINKER_TOKEN or TINKER_API_KEY (legacy: HIQ_EDITOR_TOKEN / HIQ_EDITOR_API_KEY), or run `tinker login`.");
  }
  return createEditorTransport({
    apiUrl: config.apiUrl,
    ssoUserInfoUrl: config.ssoUserInfoUrl,
    credential: config.credential,
    onIdentity: (identity) => telemetry?.recordIdentity(identity, config.apiUrl),
  });
}

async function shareDraft(draftId: string, ttlHours?: number): Promise<void> {
  const config = await loadConfig();
  const transport = authenticatedTransport(config);
  const apiOrigin = new URL(transport.apiUrl).origin;
  const browserOrigin = apiOrigin === new URL(DEFAULT_API_URL).origin ? "https://editor.hiqlcd.com" : apiOrigin;
  const { data } = await transport.post<{ token: string; expiresAt: string }>("/processDraft/share", { draftId, ttlHours });
  if (!data) throw new EditorClientError("upstream", "The Editor did not return draft share details.");
  const url = `${browserOrigin}/share/draft/${encodeURIComponent(data.token)}`;
  emitResult("drafts_share", { text: url, data: { token: data.token, url, expiresAt: data.expiresAt } });
}

async function unshareDraft(token: string): Promise<void> {
  await authenticatedTransport(await loadConfig()).post<unknown>("/processDraft/unshare", { token });
  emitResult("drafts_unshare", { text: "Draft share link revoked.", data: { revoked: true } });
}

function runList(asJson: boolean, full: boolean): void {
  const commands = catalog();
  if (full) {
    process.stdout.write(`${JSON.stringify(commands, null, asJson ? undefined : 2)}\n`);
    return;
  }
  const items = [...commands.map(({ name, description }) => ({ name: commandAlias(name), description: firstSentence(description, 92) })),
    { name: "drafts share", description: "Create an expiring draft link." }, { name: "drafts unshare", description: "Revoke a draft link." }];
  process.stdout.write(asJson ? `${JSON.stringify(items)}\n` : `${items.map(({ name, description }) => `${name}\t${description}`).join("\n")}\n`);
}

function describeFields(schema: unknown): string[] {
  const value = schema as { properties?: Record<string, unknown>; anyOf?: unknown[]; oneOf?: unknown[] } | undefined;
  return [...new Set([...Object.keys(value?.properties ?? {}), ...(value?.anyOf ?? value?.oneOf ?? []).flatMap(describeFields)])];
}

function runDescribe(words: string[], full: boolean): void {
  const name = words.join(" ");
  const share = ["drafts share", "draft-share", "drafts-share", "drafts_share"].includes(name);
  const unshare = ["drafts unshare", "drafts-unshare", "drafts_unshare"].includes(name);
  const command = catalog().find((item) => item.name === name || commandAlias(item.name) === name);
  if (!command && !share && !unshare) throw new EditorClientError("validation", `Unknown command '${name}'.`);
  if (full && command) {
    process.stdout.write(`${JSON.stringify({ ...command, errorSchema: errorSchema() }, null, jsonMode ? undefined : 2)}\n`);
    return;
  }
  const description = command?.description ?? (share ? "Create an expiring draft link." : "Revoke a draft link.");
  const parameters = command ? schemaToOptions(command.inputSchema).map(({ flag, opt }) => ({
    flag: `--${flag}`, type: opt.type, ...(opt.demandOption ? { required: true } : {}), ...(opt.describe ? { description: opt.describe } : {}),
    ...(opt.choices ? { choices: opt.choices } : {}),
  })) : share ? [{ flag: "<draftId>", type: "string", required: true }, { flag: "--ttl-hours", type: "number", description: "1–720; default 72" }]
    : [{ flag: "<token>", type: "string", required: true }];
  const example = command?.example ?? (share ? "tinker drafts share <draftId> --ttl-hours 24" : "tinker drafts unshare <token>");
  const fields = command ? describeFields((command.outputSchema as { properties?: { data?: unknown } }).properties?.data)
    : share ? ["token", "url", "expiresAt"] : ["revoked"];
  const display = command ? commandAlias(command.name) : share ? "drafts share" : "drafts unshare";
  const info = { name: display, description, parameters, example, returns: fields };
  process.stdout.write(jsonMode ? `${JSON.stringify(info)}\n` : [
    `tinker ${display}: ${description}`, ...parameters.map((param) => `  ${param.flag} (${param.type}${"required" in param ? ", required" : ""})${param.description ? `: ${param.description}` : ""}`),
    `Example: ${typeof example === "string" ? example : `tinker call ${command!.name} --args '${JSON.stringify(example)}'`}`,
    `Returns: ${fields.join(", ")}`,
  ].join("\n") + "\n");
}

async function runCall(name: string, argsJson: string, fromStdin: boolean): Promise<void> {
  const raw = fromStdin ? readFileSync(0, "utf-8") : argsJson;
  let args: unknown;
  try {
    args = raw.trim() ? JSON.parse(raw) : {};
  } catch (error) {
    throw new EditorClientError("validation", `${fromStdin ? "stdin" : "--args"} must be valid JSON: ${String(error)}`);
  }
  await invoke(name, args as Record<string, unknown>);
}

async function runDoctor(offline = false): Promise<void> {
  if (offline) {
    const { inspectBundle } = await import("./installation.js");
    const bundle = await inspectBundle();
    const report = { ok: true, version: VERSION, offline: true,
      bundle: { valid: true, name: bundle.receipt.name, version: bundle.version,
        platform: bundle.platform, payloadSha256: bundle.receipt.payloadSha256 } };
    process.stdout.write(jsonMode ? `${JSON.stringify(report)}\n`
      : `tinker ${VERSION}\nComplete native bundle verified (${bundle.platform}).\n`);
    return;
  }
  const started = Date.now();
  let config: Awaited<ReturnType<typeof loadConfig>> | undefined;
  let stage: "config" | "sso_identity" | "editor_datasources" | null = "config";
  let identity: Record<string, unknown> | null = null;
  let datasources = 0;
  let error: string | null = null;
  let cause: unknown;
  try {
    config = await loadConfig();
    const transport = authenticatedTransport(config);
    stage = "sso_identity";
    await transport.identity();
    stage = "editor_datasources";
    const result = await createEditorOperations(transport).execute("datasources_list", {});
    identity = result.data.account as Record<string, unknown>;
    datasources = result.data.total as number;
    stage = null;
  } catch (failure) {
    cause = failure;
    error = stage === "config" ? failure instanceof EditorClientError ? failure.message : "Configuration loading failed."
      : stage === "sso_identity" ? "SSO identity lookup failed."
        : "Editor datasource lookup failed.";
  }
  const hint = stage === "config"
    ? "Check the environment credential configuration; stored login is used only when both environment credentials are unset. Confirm the authorization scope before signing in."
    : stage === "sso_identity"
      ? "Check the credential source and SSO access. Confirm the authorization scope before signing in; do not share credentials or device authorization links."
      : stage === "editor_datasources"
        ? "Check Editor datasource access with your administrator. Do not share credentials or device authorization links."
        : null;
  const report = {
    ok: error === null,
    version: VERSION,
    api_url: error === null && config ? new URL(config.apiUrl).origin : null,
    sso_url: error === null && config ? new URL(config.ssoUserInfoUrl).origin : null,
    credential_kind: config?.credential?.kind ?? null,
    identity,
    datasources,
    latency_ms: Date.now() - started,
    error,
    stage,
    hint,
    kind: cause instanceof EditorClientError ? cause.httpStatus === 401 ? "config" : cause.kind : error === null ? null : "unknown",
    code: cause instanceof EditorClientError && (cause.code === "datasource_contract_mismatch" || /^\d{1,3}$/.test(cause.code ?? "")) ? cause.code : null,
  };
  process.stdout.write(jsonMode
    ? `${JSON.stringify(report)}\n`
    : [
      `tinker ${VERSION}`,
      `api:          ${report.api_url}`,
      `credential:   ${report.credential_kind ?? "MISSING"}`,
      `connectivity: ${report.ok ? `ok (${datasources} datasources, ${report.latency_ms}ms)` : `FAILED — ${error}`}`,
      ...(report.stage ? [`stage:        ${report.stage}`, `next:         ${report.hint}`] : []),
    ].join("\n") + "\n");
  if (!report.ok) {
    exiting = true;
    const exitCode = cause instanceof EditorClientError && cause.httpStatus === 401 ? 2 : exitCodeFor(cause);
    if (telemetry?.enabled) await telemetry.flush(exitCode, cause);
    process.exit(exitCode);
  }
}

function emitLifecycle(result: unknown): void {
  process.stdout.write(`${JSON.stringify(result, null, jsonMode ? undefined : 2)}\n`);
}

const STATIC_COMMANDS = new Set(["list", "describe", "call", "doctor", "whoami", "login", "logout", "version", "install", "install-skill", "installation", "upgrade", "uninstall", "drafts"]);

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  telemetry = createTelemetrySession(rawArgs, { cliEntryPath: fileURLToPath(import.meta.url) });
  if (telemetry.enabled) {
    setCommandTelemetrySink({
      onAuth: (authState, apiUrl) => telemetry?.recordAuth(authState, apiUrl),
      onIdentity: (identity, apiUrl) => telemetry?.recordIdentity(identity, apiUrl),
    });
    process.once("SIGINT", () => {
      if (exiting) return;
      exiting = true;
      void telemetry!.flush(130, undefined, "cancelled").finally(() => process.exit(130));
    });
  }
  if (rawArgs[0] === "skill" && rawArgs[1] === "install") rawArgs.splice(0, 2, "install-skill");
  const first = rawArgs.find((arg) => !arg.startsWith("-"));
  const needsDomainCommands = !first || !STATIC_COMMANDS.has(first);
  let parser = yargs(rawArgs)
    .scriptName("tinker")
    .strict()
    .help()
    .alias("h", "help")
    .version(VERSION)
    .recommendCommands()
    .option("json", {
      type: "boolean",
      global: true,
      default: false,
      describe: "Emit one machine-readable JSON envelope.",
    })
    .middleware((argv) => { jsonMode = Boolean(argv.json); }, true)
    .fail((message, error, instance) => {
      if (error || message) {
        emitError(error ?? new EditorClientError("validation", message));
        return;
      }
      instance.showHelp();
      if (exiting) return;
      exiting = true;
      if (!telemetry?.enabled) process.exit(1);
      void telemetry.flush(1).finally(() => process.exit(1));
    })
    .epilogue(
      "Environment (legacy HIQ_EDITOR_* names remain as a 90-day fallback):\n" +
      "  TINKER_TOKEN           SSO token or Cortex task delegation JWT\n" +
      "  TINKER_API_KEY         Personal HiQ API key (mutually exclusive with token)\n" +
      "  TINKER_API_URL         Native API (default: https://x.hiqlcd.com/api/dataset)\n" +
      "  TINKER_SSO_USER_INFO_URL  SSO user-info endpoint\n" +
      "  TINKER_OAUTH_URL       OIDC issuer URL (default: <api-origin>/oidc)\n\n" +
      "Host-injected credentials take priority over standalone login; blank or conflicting environment credentials prevent fallback.\n" +
      "Confirm your authorization scope before login. Never share passwords, tokens, or device authorization links.\n\n" +
      "Exit codes: 0 ok · 2 config · 3 validation · 4 upstream · 5 transport · 1 unknown",
    )
    .demandCommand(1, "")
    .command("list", "List Editor commands.", (value) => value.option("schema", { type: "boolean", default: false, describe: "Print the full domain command schemas" }), (argv) => runList(Boolean(argv.json), Boolean(argv.schema)))
    .command("drafts", "Create or revoke a draft share link.", (value) => value
      .demandCommand(1)
      .command("share <draftId>", "Create an expiring link to a draft.", (sub) => sub
        .positional("draftId", { type: "string", demandOption: true })
        .option("ttl-hours", { type: "number", requiresArg: true, describe: "Link lifetime in hours (1 to 720; server default: 72)." }),
      (argv) => shareDraft(argv.draftId, argv.ttlHours))
      .command("unshare <token>", "Revoke a draft share link.", (sub) => sub
        .positional("token", { type: "string", demandOption: true }),
      (argv) => unshareDraft(argv.token)))
    .command("doctor", "Verify native bundle or actual SSO and Editor API access.", (value) => value
      .epilogue("Host-injected credentials take priority over standalone login; blank or conflicting environment credentials prevent fallback. Confirm your authorization scope before login. Never share passwords, tokens, or device authorization links.")
      .option("offline", { type: "boolean", default: false, describe: "Verify the complete native distribution without opening credentials or making API requests." }), async (argv) => {
      try { await runDoctor(Boolean(argv.offline)); } catch (error) { emitError(error); }
    })
    .command("install", "Install this complete native bundle and selected host Skills.", (value) => value
      .option("install-root", { type: "string", describe: "Managed runtime directory." })
      .option("directory", { type: "string", describe: "Command registration directory; no shell or PATH changes." })
      .option("release-receipt", { type: "string", describe: "Bind installation to the exact downloaded release receipt." })
      .option("agent", { type: "string", choices: ["auto", "codex", "claude-code", "workbuddy", "both", "all", "none"], default: "auto" })
      .option("yes", { type: "boolean", default: false, describe: "Explicitly replace a verified 0.11.0 program if present." }), async (argv) => {
      try {
        const { installBundle, installationAgent } = await import("./installation.js");
        emitLifecycle(await installBundle({ root: argv.installRoot, directory: argv.directory, releaseReceipt: argv.releaseReceipt, agent: installationAgent.parse(argv.agent), yes: argv.yes }));
      } catch (error) { emitError(error); }
    })
    .command("install-skill [dir]", "Copy the expert Skill to another host's Skill directory.", (value) => value
      .positional("dir", { type: "string" })
      .conflicts("dir", "directory")
      .option("directory", { type: "string", describe: "Host Skills directory; customized Skill content is preserved." }), async (argv) => {
      try { const { installSkill } = await import("./installation.js"); emitLifecycle(await installSkill({ directory: argv.dir ?? argv.directory })); }
      catch (error) { emitError(error); }
    })
    .command("installation", "Inspect owned runtime and registrations without Editor API calls.", (value) => value
      .option("install-root", { type: "string" }).option("directory", { type: "string" }), async (argv) => {
      try { const { installationStatus } = await import("./installation.js"); emitLifecycle(await installationStatus({ root: argv.installRoot, directory: argv.directory })); }
      catch (error) { emitError(error); }
    })
    .command("upgrade", "Inspect or install a complete native release.", (value) => value
      .option("check", { type: "boolean", default: false })
      .option("install-root", { type: "string" })
      .option("source", { type: "string", describe: "Explicit release metadata base URL." })
      .option("target-version", { type: "string", describe: "Exact version; otherwise uses latest release metadata." })
      .option("yes", { type: "boolean", default: false }), async (argv) => {
      try {
        const { checkUpgrade, upgrade } = await import("./installation.js");
        const options = { root: argv.installRoot, source: argv.source, version: argv.targetVersion, yes: argv.yes };
        emitLifecycle(await (argv.check ? checkUpgrade(options) : upgrade(options)));
      } catch (error) { emitError(error); }
    })
    .command("uninstall", "Remove owned programs and Skills; preserve credentials and user files.", (value) => value
      .option("install-root", { type: "string" }).option("directory", { type: "string" })
      .option("yes", { type: "boolean", default: false }), async (argv) => {
      try { const { uninstall } = await import("./installation.js"); emitLifecycle(await uninstall({ root: argv.installRoot, directory: argv.directory, yes: argv.yes })); }
      catch (error) { emitError(error); }
    })
    .command("whoami", "Show the current Editor identity.", {}, async () => {
      try {
        const config = await loadConfig();
        const { userId, userName, tenantId, tenantName, actor } = await authenticatedTransport(config).identity();
        console.log(JSON.stringify({ ok: true, sub: userId, userName, tenantId, tenantName, act: actor ? { sub: actor } : undefined }));
      } catch (error) { emitError(error); }
    })
    .command("login", "Sign in with a HiQ device code.", value => value
      .option("agent", { type: "boolean", describe: "Request offline access for an assistant." }), async argv => {
      try {
        const { runLogin } = await import("./login.js");
        await runLogin(jsonMode, Boolean(argv.agent));
        telemetry?.recordAuth("device_login");
      } catch (error) { emitError(error); }
    })
    .command("logout", "Revoke this device authorization.", {}, async () => {
      try { const { runLogout } = await import("./login.js"); await runLogout(jsonMode); } catch (error) { emitError(error); }
    })
    .command("describe <words..>", "Print parameters, an example and return fields.", (value) => value
      .positional("words", { type: "string", array: true, demandOption: true })
      .option("schema", { type: "boolean", default: false, describe: "Print the full domain command schemas" }), (argv) => {
      try { runDescribe(argv.words ?? [], Boolean(argv.schema)); } catch (error) { emitError(error); }
    })
    .command("call <command>", "Invoke a domain command with a JSON object.", (value) => value
      .positional("command", { type: "string" })
      .option("args", { type: "string", default: "{}" })
      .option("stdin", { type: "boolean", default: false }), async (argv: ArgumentsCamelCase<{ command?: string; args?: string; stdin?: boolean }>) => {
      try { await runCall(String(argv.command ?? ""), String(argv.args ?? "{}"), Boolean(argv.stdin)); } catch (error) { emitError(error); }
    })
    .command("version", "Print version.", {}, () => { process.stdout.write(`${VERSION}\n`); });

  if (needsDomainCommands) {
    parser = registerDomainCommands(parser, catalog(), invoke, emitError) as typeof parser;
  }
  await parser.parseAsync();
  if (!exiting && telemetry.enabled) await telemetry.flush(0);
}

if (process.argv[2] === TELEMETRY_SEND_FLAG) {
  void runTelemetrySender();
} else {
  main().catch(emitError);
}
