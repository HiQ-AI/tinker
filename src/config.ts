/**
 * Runtime config. Read at a command's execution boundary from the environment the host
 * (Cortex Desktop / an automation runner) supplies to the CLI.
 *
 * Canonical variables (preferred; legacy HIQ_EDITOR_* equivalents remain as a
 * 90-day compatibility fallback when the matching TINKER_* variable is unset):
 *   TINKER_API_URL            — Editor native API through APISIX
 *                               (default https://x.hiqlcd.com/api/dataset).
 *   TINKER_SSO_USER_INFO_URL  — SSO user-info endpoint for resolving userId.
 *   TINKER_OAUTH_URL          — OIDC issuer URL (default <api-origin>/oidc).
 *   TINKER_TOKEN              — SSO token or delegated JWT; exclusive with API key.
 *   TINKER_API_KEY            — personal HiQ API key, sent as the Bearer
 *                               credential; exclusive with token.
 */

import { resolveEndpoints } from "./apiClient.js";
import { EditorClientError } from "./types.js";

function envValue(canonical: string, legacy: string): string | undefined {
  return process.env[canonical] !== undefined ? process.env[canonical] : process.env[legacy];
}

export function configuredEndpoints() {
  return resolveEndpoints(
    envValue("TINKER_API_URL", "HIQ_EDITOR_API_URL"),
    envValue("TINKER_SSO_USER_INFO_URL", "HIQ_EDITOR_SSO_USER_INFO_URL"),
    envValue("TINKER_OAUTH_URL", "HIQ_EDITOR_OAUTH_URL"),
  );
}

export function configuredOAuthUrl(): string | undefined {
  return envValue("TINKER_OAUTH_URL", "HIQ_EDITOR_OAUTH_URL")?.trim() || undefined;
}

export interface Config {
  /** Editor native API base URL through APISIX, no trailing slash. */
  apiUrl: string;
  /** Existing SSO user-info endpoint used to resolve the required userId header. */
  ssoUserInfoUrl: string;
  /** Explicit authentication transport; undefined when no credential is configured. */
  credential?: { kind: "access-token" | "api-key"; value: string; source: "env" | "login" };
}

async function credentialFromEnvironment(): Promise<Config["credential"]> {
  const rawToken = envValue("TINKER_TOKEN", "HIQ_EDITOR_TOKEN");
  const rawApiKey = envValue("TINKER_API_KEY", "HIQ_EDITOR_API_KEY");
  const token = rawToken?.trim() || "";
  const apiKey = rawApiKey?.trim() || "";
  if (token && apiKey) {
    throw new EditorClientError(
      "config",
      "TINKER_TOKEN and TINKER_API_KEY (or legacy HIQ_EDITOR_TOKEN and HIQ_EDITOR_API_KEY) are mutually exclusive",
    );
  }
  if (apiKey) return { kind: "api-key", value: apiKey, source: "env" };
  if (token) return { kind: "access-token", value: token, source: "env" };
  if (rawToken !== undefined || rawApiKey !== undefined) {
    throw new EditorClientError("config", "The explicitly supplied Editor credential is blank; stored login was not used.");
  }
  const { readStoredCredential } = await import("./login.js");
  const stored = await readStoredCredential();
  return stored && { ...stored, source: "login" };
}

/** Metadata/help/installation do not open a user's credential file. */
export async function loadConfig(): Promise<Config> {
  return {
    ...configuredEndpoints(),
    // Host-injected env wins; otherwise use the user's independent CLI login.
    credential: await credentialFromEnvironment(),
  };
}
