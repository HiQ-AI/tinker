import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import * as oidc from "openid-client";
import { EditorClientError } from "./types.js";
import { configuredEndpoints } from "./config.js";

export function credentialsPath(): string {
  return join(homedir(), ".config", "tinker", "credentials.json");
}

const legacyPath = () => join(homedir(), ".config", "hiq-editor", "credentials.json");

const resource = (process.env.HIQ_EDITOR_API_URL?.trim() || "https://x.hiqlcd.com/api/dataset").replace(/\/+$/, "");
const issuer = (process.env.HIQ_EDITOR_OAUTH_URL?.trim() || `${new URL(resource).origin}/oidc`).replace(/\/+$/, "");
const client_id = "tinker";
type Session = { access: string; expires: number; refresh: string; issuer: string; resource: string };
const path = credentialsPath();


async function locked<T>(action: () => Promise<T>) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.lock`;
  const acquire = () => writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  try { acquire(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const pid = Number(readFileSync(lock, "utf8"));
    try {
      process.kill(pid, 0);
      throw new EditorClientError("config", `Login is being updated by process ${pid}.`);
    } catch (probe) {
      if ((probe as NodeJS.ErrnoException).code !== "ESRCH") throw probe;
      unlinkSync(lock);
      acquire();
    }
  }
  try { return await action(); } finally { unlinkSync(lock); }
}

function discover() {
  return oidc.discovery(new URL(issuer), client_id, undefined, oidc.None());
}

function session(): Session | undefined {
  if (!existsSync(path)) return;
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (!data.access || !data.refresh || data.issuer !== issuer || data.resource !== resource) throw new EditorClientError("config", `Run ${client_id} login again.`);
  return data;
}

async function save(body: oidc.TokenEndpointResponse) {
  if (!body.access_token || !body.refresh_token || !body.expires_in) throw new EditorClientError("config", "Incomplete token response");
  const data: Session = { issuer, resource, refresh: body.refresh_token, access: body.access_token, expires: Date.now() + body.expires_in * 1000 };
  const tmp = `${path}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  renameSync(tmp, path);
}

export async function readStoredCredential(): Promise<{ kind: "access-token" | "api-key"; value: string } | undefined> {
  const source = existsSync(path) ? path : legacyPath();
  if (!existsSync(source)) return;
  const stored = JSON.parse(readFileSync(source, "utf8"));
  if (stored.kind === "api-key" && stored.token) return { kind: "api-key", value: stored.token };
  const data = session();
  if (!data) throw new EditorClientError("config", "Run tinker login again.");
  if (data.expires > Date.now() + 60000) return { kind: "access-token", value: data.access };
  return locked(async () => {
    const fresh = session();
    if (!fresh) throw new EditorClientError("config", "Login was removed");
    if (fresh.expires > Date.now() + 60000) return { kind: "access-token" as const, value: fresh.access };
    const refresh_token = fresh.refresh;
    const body = await oidc.refreshTokenGrant(await discover(), refresh_token, { resource });
    await save(body);
    return { kind: "access-token" as const, value: body.access_token };
  });
}

export async function runLogin(json: boolean, offline: boolean) {
  configuredEndpoints();
  const config = await discover();
  const device = await oidc.initiateDeviceAuthorization(config, { resource, scope: "editor" + (offline ? " offline_access" : ""), device_name: hostname() });
  const url = device.verification_uri_complete ?? device.verification_uri;
  const qr = (await import("qrcode-terminal")).default;
  qr.generate(url, { small: true }, value => process.stderr.write(`${value}\n`));
  process.stderr.write(`${device.user_code}  ${url}\n`);
  const body = await oidc.pollDeviceAuthorizationGrant(config, device, { resource });
  await locked(() => save(body));
  console.log(json ? JSON.stringify({ ok: true, scope: body.scope }) : "Signed in");
}

export async function runLogout(json: boolean) {
  configuredEndpoints();
  await locked(async () => {
    const data = session();
    if (!data) throw new EditorClientError("config", "No device login");
    await oidc.tokenRevocation(await discover(), data.refresh, { token_type_hint: "refresh_token" });
    unlinkSync(path);
    if (existsSync(legacyPath())) unlinkSync(legacyPath());
  });
  console.log(json ? JSON.stringify({ ok: true, revoked: true }) : "Authorization revoked");
}
