/**
 * CLI / MCP-facing default wiring: the operations bound to the transport built
 * from the process environment (config.ts). Hosts that embed tinker as a
 * library must not import this module — use `./api` (`createEditorClient`),
 * which reads no environment and keeps one identity per client instance.
 */

import { createEditorTransport, type EditorTransport } from "./apiClient.js";
import { loadConfig } from "./config.js";
import { createEditorOperations, type CommandResult, type EditorOperations } from "./operations.js";
import { EditorClientError } from "./types.js";

export { commandCatalog, errorSchema, COMMAND_NAMES, type CommandContract, type CommandResult } from "./operations.js";

let cached: { key: string; transport: EditorTransport; operations: EditorOperations } | undefined;

const missingCredential = () => Promise.reject(new EditorClientError("config", "No credential. Set TINKER_TOKEN or TINKER_API_KEY (legacy: HIQ_EDITOR_TOKEN / HIQ_EDITOR_API_KEY), or run `tinker login`."));

const withoutCredential = createEditorOperations({
  apiUrl: "",
  ssoUserInfoUrl: "",
  credentialKind: "access-token",
  identity: missingCredential,
  get: missingCredential,
  post: missingCredential,
});

async function defaultOperations(): Promise<EditorOperations> {
  const config = await loadConfig();
  if (!config.credential) return withoutCredential;
  const key = `${config.credential.source}:${config.credential.kind}:${config.credential.value}:${config.apiUrl}:${config.ssoUserInfoUrl}`;
  if (!cached || cached.key !== key) {
    const transport = createEditorTransport({
      apiUrl: config.apiUrl,
      ssoUserInfoUrl: config.ssoUserInfoUrl,
      credential: config.credential,
    });
    cached = { key, transport, operations: createEditorOperations(transport) };
  }
  return cached.operations;
}

/** Run one domain command with the environment credential (CLI / MCP adapter). */
export async function executeCommand(name: string, rawInput: unknown): Promise<CommandResult> {
  return (await defaultOperations()).execute(name, rawInput);
}

/** Test seam: the default transport caches identity per credential; drop it between credential scenarios. */
export function resetIdentityCache(): void {
  cached = undefined;
}
