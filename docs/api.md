# TypeScript API

Use `@hiq-ai/tinker/api` for an application that manages accounts itself. Create a client per identity. Provide exactly one of `apiKey` or `token` (SSO access token or Cortex task delegation). The client does not read the CLI login file.

```ts
import { createEditorClient } from "@hiq-ai/tinker/api";

const editor = createEditorClient({ apiKey: process.env.HIQ_EDITOR_API_KEY });
const { data } = await editor.datasourcesList();
console.log(data);
```

Use `editor.catalog()` to inspect the command schemas and `editor.execute("drafts_list", {})` to call a domain operation. Typed operations and their inputs are defined in [EditorClient](../src/api.ts).

API guarantees:

- **No environment, no login store.** The credential is the argument. `HIQ_EDITOR_*` variables are ignored.
- **One client = one identity.** SSO identity is resolved lazily once per client and never shared across clients, so a
  multi-tenant host can hold many clients side by side.
- **Cancellation everywhere.** Every method takes `{ signal, timeoutMs }`; the client-level `signal` aborts all in-flight
  requests (including the identity lookup) at once. Aborts and timeouts surface as `EditorClientError` of kind `transport`.
- **Same contract as the CLI.** `execute(name, input)` / `catalog()` use the same command names and zod schemas as
  `tinker call` / `tinker list --schema --json`; results are the same `{ text, data }`; errors are the same
  `EditorClientError` kinds and codes the CLI maps to exit codes (`config`=2, `validation`=3, `upstream`=4, `transport`=5).
