import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { EditorClientError } from "./types.js";

export function credentialsPath(): string {
  return join(homedir(), ".config", "tinker", "credentials.json");
}

const legacyPath = () => join(homedir(), ".config", "hiq-editor", "credentials.json");

const resource = (process.env.HIQ_EDITOR_API_URL?.trim() || "https://x.hiqlcd.com/api/dataset").replace(/\/+$/, "");
const issuer = (process.env.HIQ_EDITOR_OAUTH_URL?.trim() || `${new URL(resource).origin}/api/oauth2`).replace(/\/+$/, "");
const client_id = "tinker";
const entry = { service: client_id, name: `${issuer}:${resource}` };
type Vault = {
  get(key: typeof entry): Promise<string | null>;
  set(key: typeof entry & { value: string; persist: string }): Promise<void>;
  delete(key: typeof entry): Promise<boolean>;
};
const vault = (globalThis as typeof globalThis & { Bun?: { secrets: Vault } }).Bun?.secrets;
type Session = { access: string; expires: number; refresh?: string; issuer: string; resource: string };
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

async function post(endpoint: string, fields: Record<string, string>) {
  const response = await fetch(`${issuer}/${endpoint}`, { method: "POST", redirect: "error",
    body: new URLSearchParams({ client_id, ...fields }), signal: AbortSignal.timeout(30000) });
  const body = await response.json();
  if (body.error === "authorization_pending" || body.error === "slow_down") return body;
  if (!response.ok || body.error || (body.code && body.code !== 200)) {
    throw new EditorClientError("config", `${endpoint}: ${body.error || body.msg || response.status}`);
  }
  return body;
}

function session(): Session | undefined {
  if (!existsSync(path)) return;
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (!data.access || data.issuer !== issuer || data.resource !== resource) throw new EditorClientError("config", `Run ${client_id} login again.`);
  return data;
}

async function refreshOf(data: Session) {
  const value = data.refresh || await vault?.get(entry);
  if (!value) throw new EditorClientError("config", `Unlock the system credential store or run ${client_id} login.`);
  return value;
}

async function save(body: { access_token: string; refresh_token: string; expires_in: number }, file: boolean) {
  if (!body.access_token || !body.refresh_token || !body.expires_in) throw new EditorClientError("config", "Incomplete token response");
  const data: Session = { issuer, resource, access: body.access_token, expires: Date.now() + body.expires_in * 1000 };
  if (file) data.refresh = body.refresh_token;
  else await vault!.set({ ...entry, value: body.refresh_token, persist: "local" });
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
    const refresh_token = await refreshOf(fresh);
    const body = await post("token", { grant_type: "refresh_token", resource, refresh_token });
    await save(body, Boolean(fresh.refresh));
    return { kind: "access-token" as const, value: body.access_token };
  });
}

export async function runLogin(json: boolean, offline: boolean) {
  const file = offline && process.platform === "linux";
  if (!file && !vault) throw new EditorClientError("config", "Use the native CLI with a system credential store.");
  const device = await post("device_authorization", { resource, scope: "editor" + (offline ? " offline_access" : ""), device_name: hostname() });
  const url = device.verification_uri_complete;
  const qr = (await import("qrcode-terminal")).default;
  qr.generate(url, { small: true }, value => process.stderr.write(`${value}\n`));
  process.stderr.write(`${device.user_code}  ${url}\n`);
  const end = Date.now() + device.expires_in * 1000;
  let interval = device.interval;
  while (Date.now() < end) {
    await wait(interval * 1000);
    const body = await post("token", { resource, grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: device.device_code });
    if (body.error === "slow_down") interval += 5;
    if (body.error) continue;
    await locked(() => save(body, file));
    console.log(json ? JSON.stringify({ ok: true, scope: body.scope }) : "Signed in");
    return;
  }
  throw new EditorClientError("config", "Device code expired");
}

export async function runLogout(json: boolean) {
  await locked(async () => {
    const data = session();
    if (!data) throw new EditorClientError("config", "No device login");
    await post("revoke", { token: await refreshOf(data), token_type_hint: "refresh_token" });
    if (!data.refresh) await vault!.delete(entry);
    unlinkSync(path);
    if (existsSync(legacyPath())) unlinkSync(legacyPath());
  });
  console.log(json ? JSON.stringify({ ok: true, revoked: true }) : "Authorization revoked");
}
