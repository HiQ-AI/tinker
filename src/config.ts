/**
 * Runtime config. Read at a command's execution boundary from the environment the host
 * (Cortex Desktop / an automation runner) supplies to the CLI.
 *
 *   HIQ_EDITOR_API_URL     — Editor native API through APISIX
 *                            (default https://x.hiqlcd.com/api/dataset).
 *   HIQ_EDITOR_API_KEY     — a personal HiQ API key, sent as the Bearer
 *                            credential; exclusive with token.
 */

import { resolveEndpoints } from "./apiClient.js";

export function configuredEndpoints() {
  return resolveEndpoints(process.env.HIQ_EDITOR_API_URL, process.env.HIQ_EDITOR_SSO_USER_INFO_URL, process.env.HIQ_EDITOR_OAUTH_URL);
}

export interface Config {
  /** Editor native API base URL through APISIX, no trailing slash. */
  apiUrl: string;
  /** Existing SSO user-info endpoint used to resolve the required userId header. */
  ssoUserInfoUrl: string;
  /** Explicit authentication transport; undefined when no credential is configured. */
  credential?: { kind: "access-token" | "api-key"; value: string; source: "env" | "login" };
}

import { EditorClientError } from "./types.js";

async function credentialFromEnvironment(): Promise<Config["credential"]> {
  const token = process.env.HIQ_EDITOR_TOKEN?.trim() || "";
  const apiKey = process.env.HIQ_EDITOR_API_KEY?.trim() || "";
  if (token && apiKey) {
    throw new EditorClientError("config", "HIQ_EDITOR_TOKEN and HIQ_EDITOR_API_KEY are mutually exclusive");
  }
  if (apiKey) return { kind: "api-key", value: apiKey, source: "env" };
  if (token) return { kind: "access-token", value: token, source: "env" };
  if (process.env.HIQ_EDITOR_TOKEN !== undefined || process.env.HIQ_EDITOR_API_KEY !== undefined) {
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
