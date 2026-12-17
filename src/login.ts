/**
 * `tinker login` — self-serve QR sign-in for environments where no host
 * injects HIQ_EDITOR_TOKEN (Claude Code, WorkBuddy, any third-party agent
 * runtime). Runs the deck OAuth device flow (RFC 8628, scope `editor`):
 * prints a QR + authorize link, the user approves on cortex.hiq.earth, and the
 * flow returns the user's SSO accessToken — the exact credential the editor
 * server authenticates (config.ts falls back to the stored file when the env
 * var is absent). `hiq-editor logout` deletes it.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { EditorClientError } from "./types.js";
import { VERSION } from "./version.js";

const OAUTH_BASE = (
  process.env.HIQ_EDITOR_OAUTH_URL?.trim() || "https://x.hiqlcd.com/api/cortex/oauth"
).replace(/\/+$/, "");

const API_KEYS_URL = new URL(
  "/api/sso/user/api-keys",
  process.env.HIQ_EDITOR_SSO_USER_INFO_URL?.trim() || "https://x.hiqlcd.com",
).toString();

export function credentialsPath(): string {
  return join(homedir(), ".config", "tinker", "credentials.json");
}

const legacyPath = () => join(homedir(), ".config", "hiq-editor", "credentials.json");

export function readStoredCredential(path = credentialsPath()): { kind: "access-token" | "api-key"; value: string } | undefined {
  let contents: string;
  try {
    contents = readFileSync(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return path === credentialsPath() ? readStoredCredential(legacyPath()) : undefined;
    throw new EditorClientError("config", "Cannot read stored Editor credentials. Preserve the file and check its permissions.");
  }
  let stored: unknown;
  try { stored = JSON.parse(contents); }
  catch { throw new EditorClientError("config", "Stored Editor credentials are not valid JSON. Preserve the file and repair it explicitly."); }
  if (!stored || typeof stored !== "object" || typeof (stored as { token?: unknown }).token !== "string"
    || !(stored as { token: string }).token.trim()) {
    throw new EditorClientError("config", "Stored Editor credentials have no valid token. Preserve the file and repair it explicitly.");
  }
  const { kind, token } = stored as { kind?: unknown; token: string };
  return { kind: kind === "api-key" ? "api-key" : "access-token", value: token.trim() };
}

async function issueApiKey(ssoToken: string): Promise<string> {
  const resp = await fetch(API_KEYS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ssoToken}` },
    body: JSON.stringify({ name: `hiq-editor ${hostname()}`.slice(0, 100) }),
  });
  const body = (await resp.json().catch(() => ({}))) as { code?: unknown; msg?: string; data?: { key?: unknown } };
  if (!resp.ok || String(body.code) !== "200" || typeof body.data?.key !== "string") {
    throw new EditorClientError("upstream", `API key issuance failed: HTTP ${resp.status} ${body.msg ?? ""}`.trim());
  }
  return body.data.key;
}

interface DeviceAuthz {
  device_code: string;
  user_code: string;
  verification_uri_complete: string;
  expires_in?: number;
  interval?: number;
}

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function runLogin(json: boolean, apiKey: boolean): Promise<void> {
  const resp = await postJson(`${OAUTH_BASE}/device_authorization`, {
    // agent_id 是稳定机器标识;授权页对已知 id 显示本地化名(HiQ 数据集编辑器 CLI /
    // HiQ Editor CLI),agent_name 只是未收录时的回落。
    agent_id: "hiq-editor-cli",
    agent_name: "HiQ Editor CLI",
    // editor(deck ≥0.7.223):同样换 SSO accessToken,但授权页如实展示
    // 「读取与录入 LCA 数据集」—— 别换回 lca_data,那页文案只写了查询。
    scope: "editor",
    client_skill: "hiq-editor-cli",
    client_host: process.env.HIQ_EDITOR_CLIENT_HOST?.trim() || "cli",
    client_version: VERSION,
  });
  if (!resp.ok) {
    throw new EditorClientError(
      "transport",
      `device_authorization failed: HTTP ${resp.status} ${await resp.text()}`,
    );
  }
  const d = (await resp.json()) as DeviceAuthz;
  const url = d.verification_uri_complete;

  // Progress/UI on stderr — stdout stays reserved for the final result.
  const qrcode = (await import("qrcode-terminal")).default;
  await new Promise<void>((resolve) => {
    qrcode.generate(url, { small: true }, (q: string) => {
      process.stderr.write(q + "\n");
      resolve();
    });
  });
  process.stderr.write(
    `Scan the QR code, or open the link to authorize (code ${d.user_code}):\n${url}\nWaiting for approval...\n`,
  );

  const deadline = Date.now() + (d.expires_in ?? 600) * 1000;
  const intervalMs = Math.max(d.interval ?? 5, 2) * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const tr = await postJson(`${OAUTH_BASE}/token`, { device_code: d.device_code });
    if (tr.status === 428) continue; // authorization_pending — keep polling
    if (!tr.ok) {
      throw new EditorClientError("upstream", `authorization failed: HTTP ${tr.status} ${await tr.text()}`);
    }
    const tok = (await tr.json()) as { access_token: string; owner?: string; scope?: string };
    const kind = apiKey ? "api-key" : "access-token";
    const token = apiKey ? await issueApiKey(tok.access_token) : tok.access_token;
    const p = credentialsPath();
    mkdirSync(join(homedir(), ".config", "tinker"), { recursive: true });
    writeFileSync(
      p,
      JSON.stringify(
        { kind, token, owner: tok.owner ?? null, scope: tok.scope ?? null, obtained_at: new Date().toISOString() },
        null,
        2,
      ) + "\n",
    );
    chmodSync(p, 0o600);
    process.stdout.write(
      json
        ? JSON.stringify({ ok: true, owner: tok.owner ?? null, credential_kind: kind, credentials: p }) + "\n"
        : `Signed in${tok.owner ? ` as ${tok.owner}` : ""} (${kind}). Credentials stored at ${p}\n`,
    );
    return;
  }
  throw new EditorClientError("upstream", "authorization timed out — run `tinker login` again.");
}

export function runLogout(json: boolean): void {
  const paths = [legacyPath(), credentialsPath()].filter(p => existsSync(p));
  const had = paths.length > 0;
  for (const p of paths) unlinkSync(p);
  process.stdout.write(
    json
      ? JSON.stringify({ ok: true, removed: had }) + "\n"
      : had
        ? "Signed out — stored credentials removed.\n"
        : "No stored credentials.\n",
  );
}
