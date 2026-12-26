/**
 * Privacy-preserving, non-blocking CLI usage telemetry.
 *
 * Strictly enforces a 15-field allowlisted JSON envelope (schema_version "1.0").
 * Never collects query text, arguments, file paths/contents, IDs, credentials,
 * PII, raw argv, or error message strings. Opt-out short-circuits before any
 * hashing, DNS lookup, network call, or subprocess spawn.
 */

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { VERSION } from "./version.js";

declare const HIQ_EDITOR_STANDALONE: boolean;
const isStandaloneRuntime = typeof HIQ_EDITOR_STANDALONE !== "undefined" && HIQ_EDITOR_STANDALONE;

export const TELEMETRY_SCHEMA_VERSION = "1.0";
export const TELEMETRY_CLI_NAME = "tinker";
export const DEFAULT_TELEMETRY_ENDPOINT = "https://x.hiqlcd.com/api/telemetry/v1/cli-events";
export const TELEMETRY_TIMEOUT_MS = 300;
export const TELEMETRY_SEND_FLAG = "--__hiq-telemetry-send";
export const TELEMETRY_PAYLOAD_ENV = "HIQ_TELEMETRY_INTERNAL_PAYLOAD";
export const TELEMETRY_MAX_EVENTS = 20;
export const TELEMETRY_MAX_PAYLOAD_BYTES = 32 * 1024;

export type TelemetryOs = "darwin" | "linux" | "win32" | "other";
export type TelemetryArch = "arm64" | "x64" | "other";
export type TelemetryErrorClass =
  | "config"
  | "validation"
  | "auth"
  | "forbidden"
  | "not_found"
  | "rate_limit"
  | "upstream"
  | "transport"
  | "timeout"
  | "cancelled"
  | "unknown";
export type TelemetryAuthState =
  | "none"
  | "device_login"
  | "api_key"
  | "access_token"
  | "expired"
  | "unknown";
export type TelemetryHostAgent =
  | "terminal"
  | "workbuddy"
  | "claude-code"
  | "codex"
  | "desktop"
  | "ci"
  | "mcp"
  | "other"
  | "unknown";

export interface TelemetryEvent {
  event_id: string;
  ts: string;
  cli: typeof TELEMETRY_CLI_NAME;
  cli_version: string;
  command_group: string;
  subcommand: string;
  os: TelemetryOs;
  arch: TelemetryArch;
  exit_code: number;
  error_class: TelemetryErrorClass | null;
  duration_ms: number;
  auth_state: TelemetryAuthState;
  tenant_hash: string | null;
  user_hash: string | null;
  host_agent: TelemetryHostAgent;
}

export interface TelemetryEnvelope {
  schema_version: typeof TELEMETRY_SCHEMA_VERSION;
  events: TelemetryEvent[];
}

export const TELEMETRY_EVENT_FIELDS = [
  "event_id",
  "ts",
  "cli",
  "cli_version",
  "command_group",
  "subcommand",
  "os",
  "arch",
  "exit_code",
  "error_class",
  "duration_ms",
  "auth_state",
  "tenant_hash",
  "user_hash",
  "host_agent",
] as const;

const ALLOWED_GROUPS_BY_COMMAND = new Map<string, { group: string; subcommand: string }>([
  // auth
  ["login", { group: "auth", subcommand: "login" }],
  ["logout", { group: "auth", subcommand: "logout" }],
  ["whoami", { group: "auth", subcommand: "whoami" }],
  ["doctor", { group: "auth", subcommand: "doctor" }],
  // catalog
  ["list", { group: "catalog", subcommand: "list" }],
  ["describe", { group: "catalog", subcommand: "describe" }],
  ["datasources-list", { group: "catalog", subcommand: "datasources-list" }],
  ["dictionary-search", { group: "catalog", subcommand: "dictionary-search" }],
  ["flow-properties-list", { group: "catalog", subcommand: "flow-properties-list" }],
  ["flows-search", { group: "catalog", subcommand: "flows-search" }],
  ["data-items-search", { group: "catalog", subcommand: "data-items-search" }],
  ["product-categories-search", { group: "catalog", subcommand: "product-categories-search" }],
  ["sources-search", { group: "catalog", subcommand: "sources-search" }],
  ["persons-search", { group: "catalog", subcommand: "persons-search" }],
  ["background-locate", { group: "catalog", subcommand: "background-locate" }],
  ["market-options", { group: "catalog", subcommand: "market-options" }],
  // process
  ["processes-list", { group: "process", subcommand: "processes-list" }],
  ["process-show", { group: "process", subcommand: "process-show" }],
  ["process-update", { group: "process", subcommand: "process-update" }],
  ["process-item-update", { group: "process", subcommand: "process-item-update" }],
  ["process-trial-calculate", { group: "process", subcommand: "process-trial-calculate" }],
  ["process-submit-review", { group: "process", subcommand: "process-submit-review" }],
  // draft
  ["drafts-list", { group: "draft", subcommand: "drafts-list" }],
  ["draft-show", { group: "draft", subcommand: "draft-show" }],
  ["draft-upr-check", { group: "draft", subcommand: "draft-upr-check" }],
  ["draft-upr-import", { group: "draft", subcommand: "draft-upr-import" }],
  ["draft-create", { group: "draft", subcommand: "draft-create" }],
  ["draft-save", { group: "draft", subcommand: "draft-save" }],
  ["draft-submit", { group: "draft", subcommand: "draft-submit" }],
  ["draft-delete", { group: "draft", subcommand: "draft-delete" }],
  ["drafts-share", { group: "draft", subcommand: "drafts-share" }],
  ["drafts-unshare", { group: "draft", subcommand: "drafts-unshare" }],
  // market
  ["market-expand", { group: "market", subcommand: "market-expand" }],
  // runtime
  ["install", { group: "runtime", subcommand: "install" }],
  ["call", { group: "runtime", subcommand: "call" }],
]);

const HOST_AGENT_VALUES = new Set<TelemetryHostAgent>([
  "terminal",
  "workbuddy",
  "claude-code",
  "codex",
  "desktop",
  "ci",
  "mcp",
  "other",
  "unknown",
]);

const CHILD_ENV_ALLOWLIST = [
  "PATH",
  "SystemRoot",
  "WINDIR",
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
] as const;

const SAFE_EXEC_VALUE_FLAGS = new Set(["--import", "--loader", "--experimental-loader", "-r", "--require", "--conditions"]);
const SAFE_EXEC_BOOL_FLAGS = new Set(["--experimental-strip-types", "--no-warnings"]);

const TRUTHY_NO_TELEMETRY = new Set(["1", "true", "yes", "on"]);
const TRUTHY_DNT = new Set(["1", "true"]);
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX16_RE = /^[0-9a-f]{16}$/;

function isEnvTruthy(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

export function isTelemetryDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const noTelemetry = env.HIQ_NO_TELEMETRY?.trim().toLowerCase();
  if (noTelemetry && TRUTHY_NO_TELEMETRY.has(noTelemetry)) return true;

  const dnt = env.DO_NOT_TRACK?.trim().toLowerCase();
  if (dnt && TRUTHY_DNT.has(dnt)) return true;

  if (env.HIQ_TELEMETRY_ENDPOINT !== undefined && env.HIQ_TELEMETRY_ENDPOINT.trim() === "") {
    return true;
  }

  return false;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function resolveTelemetryEndpoint(env: NodeJS.ProcessEnv = process.env): string | null {
  if (isTelemetryDisabled(env)) return null;
  const raw = env.HIQ_TELEMETRY_ENDPOINT === undefined
    ? DEFAULT_TELEMETRY_ENDPOINT
    : env.HIQ_TELEMETRY_ENDPOINT.trim();
  if (!raw || !URL.canParse(raw)) return null;
  const parsed = new URL(raw);
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === "https:") return parsed.toString();
  const host = parsed.hostname.replace(/\.$/, "").toLowerCase();
  if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(host)) {
    return parsed.toString();
  }
  return null;
}

export function normalizeOs(platform: string = process.platform): TelemetryOs {
  if (platform === "darwin" || platform === "linux" || platform === "win32") return platform;
  return "other";
}

export function normalizeArch(arch: string = process.arch): TelemetryArch {
  if (arch === "arm64" || arch === "aarch64") return "arm64";
  if (arch === "x64" || arch === "x86_64" || arch === "amd64") return "x64";
  return "other";
}

export function hashTelemetryId(
  kind: "tenant" | "user",
  installDomain: string | undefined,
  rawId: string | undefined,
): string | null {
  const domain = installDomain?.trim().replace(/\.$/, "").toLowerCase();
  const id = rawId?.trim();
  if (!domain || !id || id.includes("@")) return null;
  return createHash("sha256")
    .update(`hiq-cli-v1:${kind}:${domain}:${id}`, "utf8")
    .digest("hex")
    .slice(0, 16);
}

export function extractInstallDomain(apiUrl: string | undefined): string | undefined {
  if (!apiUrl || !URL.canParse(apiUrl)) return undefined;
  return new URL(apiUrl).hostname.replace(/\.$/, "").toLowerCase() || undefined;
}

export function authStateFromCredential(
  credential: { kind: "access-token" | "api-key"; source: "env" | "login" } | undefined,
): TelemetryAuthState {
  if (!credential) return "none";
  if (credential.kind === "api-key") return "api_key";
  return credential.source === "login" ? "device_login" : "access_token";
}

export function classifyCommand(rawArgs: readonly string[]): { command_group: string; subcommand: string } {
  const positionals: string[] = [];
  for (let i = 0; i < rawArgs.length && positionals.length < 2; i++) {
    const token = rawArgs[i]!;
    if (token === "--") break;
    if (token === "--json") continue;
    if (token.startsWith("-")) break;
    positionals.push(token);
  }
  const first = positionals[0];
  if (!first) return { command_group: "other", subcommand: "unknown" };
  if (first === "drafts") {
    const second = positionals[1];
    if (second === "share") return { command_group: "draft", subcommand: "drafts-share" };
    if (second === "unshare") return { command_group: "draft", subcommand: "drafts-unshare" };
    return { command_group: "other", subcommand: "unknown" };
  }
  const mapped = ALLOWED_GROUPS_BY_COMMAND.get(first);
  return mapped
    ? { command_group: mapped.group, subcommand: mapped.subcommand }
    : { command_group: "other", subcommand: "unknown" };
}

export function isSuppressedInvocation(rawArgs: readonly string[]): boolean {
  if (rawArgs[0] === TELEMETRY_SEND_FLAG) return true;
  let sawFirstPositional = false;
  for (let i = 0; i < rawArgs.length; i++) {
    const token = rawArgs[i]!;
    if (token === "--") break;
    if (token === "--args") {
      i++;
      continue;
    }
    if (token.startsWith("--args=")) continue;
    if (token === "--help" || token === "-h" || token === "--version") return true;
    if (!sawFirstPositional && token !== "--json" && !token.startsWith("-")) {
      sawFirstPositional = true;
      if (token === "version") return true;
    }
  }
  return false;
}

function installAgentFlagValue(rawArgs: readonly string[]): string | undefined {
  let firstPositional: string | undefined;
  for (let i = 0; i < rawArgs.length; i++) {
    const token = rawArgs[i]!;
    if (token === "--") break;
    if (!firstPositional && token !== "--json" && !token.startsWith("-")) {
      firstPositional = token;
      if (firstPositional !== "install") return undefined;
      continue;
    }
    if (firstPositional === "install") {
      if (token === "--agent" && i + 1 < rawArgs.length) return rawArgs[i + 1];
      if (token.startsWith("--agent=")) return token.slice("--agent=".length);
    }
  }
  return undefined;
}

export function detectHostAgent(
  rawArgs: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  isTty: boolean = Boolean(process.stdout.isTTY || process.stdin.isTTY),
): TelemetryHostAgent {
  const explicit = (env.HIQ_HOST_AGENT ?? env.TINKER_HOST_AGENT)?.trim().toLowerCase() as TelemetryHostAgent | undefined;
  if (explicit && HOST_AGENT_VALUES.has(explicit)) return explicit;

  const agentFlag = installAgentFlagValue(rawArgs)?.trim().toLowerCase();
  if (agentFlag === "workbuddy" || agentFlag === "claude-code" || agentFlag === "codex") {
    return agentFlag;
  }

  if (
    isEnvTruthy(env.WORKBUDDY)
    || isEnvTruthy(env.WORKBUDDY_AGENT)
    || isEnvTruthy(env.WORKBUDDY_SESSION_ID)
    || isEnvTruthy(env.WORKBUDDY_ENV)
    || isEnvTruthy(env.CODEBUDDY_SESSION_ID)
  ) {
    return "workbuddy";
  }
  if (isEnvTruthy(env.CLAUDECODE) || isEnvTruthy(env.CLAUDE_CODE) || isEnvTruthy(env.CLAUDE_CODE_ENTRYPOINT)) {
    return "claude-code";
  }
  if (
    isEnvTruthy(env.CODEX_THREAD_ID)
    || isEnvTruthy(env.CODEX_SANDBOX)
    || isEnvTruthy(env.CODEX_CLI_VERSION)
    || isEnvTruthy(env.CODEX_CI)
  ) {
    return "codex";
  }
  if (isEnvTruthy(env.CORTEX_DESKTOP) || isEnvTruthy(env.HIQ_DESKTOP)) {
    return "desktop";
  }
  if (
    isEnvTruthy(env.CI)
    || isEnvTruthy(env.GITHUB_ACTIONS)
    || isEnvTruthy(env.GITLAB_CI)
    || isEnvTruthy(env.BUILDKITE)
    || isEnvTruthy(env.JENKINS_URL)
    || isEnvTruthy(env.CIRCLECI)
  ) {
    return "ci";
  }
  return isTty ? "terminal" : "unknown";
}

interface StructuredErrorLike {
  name?: unknown;
  kind?: unknown;
  code?: unknown;
  httpStatus?: unknown;
}

function structuredStatusCode(error: StructuredErrorLike): number | undefined {
  if (typeof error.httpStatus === "number" && Number.isInteger(error.httpStatus)) return error.httpStatus;
  if (error.code === "401" || error.code === 401) return 401;
  if (error.code === "403" || error.code === 403) return 403;
  if (error.code === "404" || error.code === 404) return 404;
  if (error.code === "429" || error.code === 429) return 429;
  return undefined;
}

/** Map structured error metadata (never free-form error text) to error_class. */
export function classifyError(exitCode: number, error?: unknown): TelemetryErrorClass | null {
  if (exitCode === 0) return null;
  if (error && typeof error === "object") {
    const structured = error as StructuredErrorLike;
    if (structured.name === "TimeoutError") return "timeout";
    if (structured.name === "AbortError") return "cancelled";
    const status = structuredStatusCode(structured);
    if (status === 401) return "auth";
    if (status === 403) return "forbidden";
    if (status === 404) return "not_found";
    if (status === 429) return "rate_limit";
    switch (structured.kind) {
      case "config": return "config";
      case "validation": return "validation";
      case "upstream": return "upstream";
      case "transport": return "transport";
    }
  }
  switch (exitCode) {
    case 2: return "config";
    case 3: return "validation";
    case 4: return "upstream";
    case 5: return "transport";
    default: return "unknown";
  }
}

export interface BuildEventInput {
  rawArgs: readonly string[];
  exitCode: number;
  durationMs: number;
  error?: unknown;
  errorClassOverride?: TelemetryErrorClass | null;
  authState?: TelemetryAuthState;
  installDomain?: string;
  tenantId?: string;
  userId?: string;
  version?: string;
  platform?: string;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  isTty?: boolean;
  now?: Date;
}

export function buildTelemetryEvent(input: BuildEventInput): TelemetryEvent {
  const normalizedExit = Number.isInteger(input.exitCode) && input.exitCode >= 0 && input.exitCode <= 255
    ? input.exitCode
    : input.exitCode === 0 ? 0 : 1;
  const { command_group, subcommand } = classifyCommand(input.rawArgs);
  const rawVersion = input.version ?? VERSION;
  const cliVersion = rawVersion.length <= 32 && SEMVER_RE.test(rawVersion) ? rawVersion : "0.0.0";
  const durationMs = Math.min(86_400_000, Math.max(0, Math.round(input.durationMs)));
  const ts = (input.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
  const errorClass = normalizedExit === 0
    ? null
    : (input.errorClassOverride !== undefined && input.errorClassOverride !== null
      ? input.errorClassOverride
      : classifyError(normalizedExit, input.error));

  return {
    event_id: randomUUID().toLowerCase(),
    ts,
    cli: TELEMETRY_CLI_NAME,
    cli_version: cliVersion,
    command_group,
    subcommand,
    os: normalizeOs(input.platform),
    arch: normalizeArch(input.arch),
    exit_code: normalizedExit,
    error_class: errorClass,
    duration_ms: durationMs,
    auth_state: input.authState ?? "unknown",
    tenant_hash: hashTelemetryId("tenant", input.installDomain, input.tenantId),
    user_hash: hashTelemetryId("user", input.installDomain, input.userId),
    host_agent: detectHostAgent(input.rawArgs, input.env, input.isTty),
  };
}

export function isValidTelemetryEnvelope(value: unknown): value is TelemetryEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("schema_version") || !keys.includes("events")) return false;
  const env = value as { schema_version?: unknown; events?: unknown };
  if (env.schema_version !== TELEMETRY_SCHEMA_VERSION) return false;
  if (!Array.isArray(env.events) || env.events.length === 0 || env.events.length > TELEMETRY_MAX_EVENTS) return false;
  for (const item of env.events) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const itemKeys = Object.keys(item);
    if (itemKeys.length !== TELEMETRY_EVENT_FIELDS.length) return false;
    for (const field of TELEMETRY_EVENT_FIELDS) {
      if (!(field in item)) return false;
    }
    const event = item as Record<string, unknown>;
    if (typeof event.event_id !== "string" || !UUID_V4_RE.test(event.event_id)) return false;
    if (event.cli !== TELEMETRY_CLI_NAME) return false;
    if (event.tenant_hash !== null && (typeof event.tenant_hash !== "string" || !HEX16_RE.test(event.tenant_hash))) return false;
    if (event.user_hash !== null && (typeof event.user_hash !== "string" || !HEX16_RE.test(event.user_hash))) return false;
  }
  return true;
}

function safeLoaderExecArgv(execArgv: readonly string[]): string[] {
  const args: string[] = [];
  for (let i = 0; i < execArgv.length; i++) {
    const token = execArgv[i]!;
    if (SAFE_EXEC_BOOL_FLAGS.has(token)) {
      args.push(token);
      continue;
    }
    if (SAFE_EXEC_VALUE_FLAGS.has(token) && i + 1 < execArgv.length) {
      args.push(token, execArgv[++i]!);
      continue;
    }
    for (const flag of SAFE_EXEC_VALUE_FLAGS) {
      if (token.startsWith(`${flag}=`)) {
        args.push(token);
        break;
      }
    }
  }
  return args;
}

function buildChildEnv(endpoint: string, payloadJson: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {};
  for (const key of CHILD_ENV_ALLOWLIST) {
    if (env[key] !== undefined) childEnv[key] = env[key];
  }
  childEnv.HIQ_TELEMETRY_ENDPOINT = endpoint;
  childEnv[TELEMETRY_PAYLOAD_ENV] = payloadJson;
  return childEnv;
}

export interface SendTelemetryOptions {
  endpoint: string;
  envelope: TelemetryEnvelope;
  cliEntryPath?: string;
  env?: NodeJS.ProcessEnv;
  standalone?: boolean;
  spawnImpl?: typeof spawn;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function sendTelemetryDirect(
  endpoint: string,
  payloadJson: string,
  timeoutMs: number = TELEMETRY_TIMEOUT_MS,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  try {
    if (Buffer.byteLength(payloadJson, "utf8") > TELEMETRY_MAX_PAYLOAD_BYTES) return;
    await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-HiQ-Telemetry-Schema": TELEMETRY_SCHEMA_VERSION,
      },
      body: payloadJson,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // Best-effort fire-and-forget: silently drop all failures.
  }
}

export function spawnTelemetrySender(options: SendTelemetryOptions, payloadJson: string): boolean {
  const standalone = options.standalone ?? isStandaloneRuntime;
  const spawnFn = options.spawnImpl ?? spawn;
  const env = options.env ?? process.env;
  const args = standalone
    ? [TELEMETRY_SEND_FLAG]
    : options.cliEntryPath
      ? [...safeLoaderExecArgv(process.execArgv), options.cliEntryPath, TELEMETRY_SEND_FLAG]
      : null;
  if (!args) return false;
  try {
    const child = spawnFn(process.execPath, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
      windowsHide: true,
      env: buildChildEnv(options.endpoint, payloadJson, env),
    });
    child.once("error", () => {});
    if (!child.pid) return false;
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Dispatch Mode A (detached child) with automatic Mode B (bounded in-process fetch) fallback. */
export async function dispatchTelemetry(options: SendTelemetryOptions): Promise<"subprocess" | "inline" | "dropped"> {
  try {
    const payloadJson = JSON.stringify(options.envelope);
    if (Buffer.byteLength(payloadJson, "utf8") > TELEMETRY_MAX_PAYLOAD_BYTES) return "dropped";
    if (spawnTelemetrySender(options, payloadJson)) return "subprocess";
    await sendTelemetryDirect(
      options.endpoint,
      payloadJson,
      options.timeoutMs ?? TELEMETRY_TIMEOUT_MS,
      options.fetchImpl ?? globalThis.fetch,
    );
    return "inline";
  } catch {
    return "dropped";
  }
}

/** Hidden child entrypoint: never recurses, never writes stdout/stderr, always exits 0 within 300ms. */
export async function runTelemetrySender(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = globalThis.fetch,
  exitImpl: (code: number) => never = (code) => process.exit(code),
): Promise<never> {
  const rawPayload = env[TELEMETRY_PAYLOAD_ENV];
  delete env[TELEMETRY_PAYLOAD_ENV];
  let hardTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (isTelemetryDisabled(env)) return exitImpl(0);
    const endpoint = resolveTelemetryEndpoint(env);
    if (!endpoint || !rawPayload) return exitImpl(0);
    if (Buffer.byteLength(rawPayload, "utf8") > TELEMETRY_MAX_PAYLOAD_BYTES) return exitImpl(0);
    const parsed: unknown = JSON.parse(rawPayload);
    if (!isValidTelemetryEnvelope(parsed)) return exitImpl(0);
    hardTimer = setTimeout(() => {
      try { exitImpl(0); } catch { /* ignore */ }
    }, TELEMETRY_TIMEOUT_MS);
    hardTimer.unref?.();
    await sendTelemetryDirect(endpoint, rawPayload, TELEMETRY_TIMEOUT_MS, fetchImpl);
  } catch {
    // Silent drop; never emit diagnostics or non-zero exit status.
  } finally {
    if (hardTimer) clearTimeout(hardTimer);
  }
  return exitImpl(0);
}

export interface TelemetrySession {
  readonly enabled: boolean;
  recordAuth(authState: TelemetryAuthState, apiUrl?: string): void;
  recordIdentity(identity: { userId?: string; tenantId?: string }, apiUrl?: string): void;
  flush(exitCode: number, error?: unknown, errorClassOverride?: TelemetryErrorClass | null): Promise<void>;
}

const NOOP_SESSION: TelemetrySession = {
  enabled: false,
  recordAuth() {},
  recordIdentity() {},
  async flush() {},
};

export function createTelemetrySession(
  rawArgs: readonly string[],
  options: { cliEntryPath?: string; env?: NodeJS.ProcessEnv } = {},
): TelemetrySession {
  const env = options.env ?? process.env;
  const endpoint = resolveTelemetryEndpoint(env);
  if (!endpoint) return NOOP_SESSION;
  const argsSnapshot = [...rawArgs];
  if (isSuppressedInvocation(argsSnapshot)) return NOOP_SESSION;

  const startNs = process.hrtime.bigint();
  let authState: TelemetryAuthState = "unknown";
  let installDomain: string | undefined;
  let tenantId: string | undefined;
  let userId: string | undefined;
  let flushed = false;

  return {
    enabled: true,
    recordAuth(nextAuthState, apiUrl) {
      authState = nextAuthState;
      const domain = extractInstallDomain(apiUrl);
      if (domain) installDomain = domain;
    },
    recordIdentity(identity, apiUrl) {
      if (identity.tenantId?.trim()) tenantId = identity.tenantId.trim();
      if (identity.userId?.trim()) userId = identity.userId.trim();
      const domain = extractInstallDomain(apiUrl);
      if (domain) installDomain = domain;
    },
    async flush(exitCode, error, errorClassOverride) {
      if (flushed) return;
      flushed = true;
      try {
        const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
        const event = buildTelemetryEvent({
          rawArgs: argsSnapshot,
          exitCode,
          durationMs,
          error,
          errorClassOverride,
          authState,
          installDomain,
          tenantId,
          userId,
          env,
        });
        await dispatchTelemetry({
          endpoint,
          envelope: { schema_version: TELEMETRY_SCHEMA_VERSION, events: [event] },
          cliEntryPath: options.cliEntryPath,
          env,
        });
      } catch {
        // Never interfere with CLI exit or output.
      }
    },
  };
}
