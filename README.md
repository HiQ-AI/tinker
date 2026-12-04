# @hiq-ai/hiq-editor

HiQ Editor expert for a person or a host Agent working with the HiQ LCA Dataset Editor.
Its physical Skill guides the Editor operations, including the draft box. The CLI calls the Editor's
native Spring Boot API through the existing APISIX route; it does not use MCP as
its transport. An optional stdio MCP adapter exposes the same stable domain
commands to third-party MCP hosts.

## Architecture

```text
agent / script / ctx.editor
          |
          | subprocess + JSON
          v
      hiq-editor CLI
      - validates inputs
      - aggregates native calls
      - performs readback
      - emits one JSON result
          |
          | SSO credential + userId
          v
x.hiqlcd.com/api/dataset/*  (APISIX)
          |
          v
Editor native application API
```

The host Agent owns the conversation and decides when to invoke each operation.
`hiq-editor` owns input validation, its native API sequence and authoritative
readback. CLI, API and MCP share one catalog and implementation.

## Install

The **0.13.1 stable release** is available through HiQ Downloads. The
[installation guide](https://download.hiq.earth/cli/hiq-editor/install.md)
describes native installation and mandatory release receipts.
The [stable version receipt](https://download.hiq.earth/cli/hiq-editor/latest/latest.json)
selects the default installation and upgrade version. No GitHub account or
repository access is required to download or upgrade.
See [INSTALL.md](INSTALL.md) for host registration, exact-version downloads and
isolated installation. npm `latest` is 0.13.1; `next` remains the separate
0.12.0-dev.1 preview.

```bash
curl -fsSL https://download.hiq.earth/cli/hiq-editor/install.sh | sh
```

```powershell
irm https://download.hiq.earth/cli/hiq-editor/install.ps1 | iex
```

With Node.js installed:

```bash
npx @hiq-ai/hiq-editor doctor
```

## Authentication

Credentials are issued and validated by the existing HiQ SSO. Set exactly one:

- `HIQ_EDITOR_TOKEN`: personal SSO token or a Cortex task delegation JWT.
- `HIQ_EDITOR_API_KEY`: organization automation credential issued by HiQ SSO.
- `hiq-editor login`: interactive device login for a standalone installation.

The CLI first calls `/api/sso/user/info/current` with that credential to resolve
the authenticated `userId`, then sends the same credential plus `userId` to the
native Editor API. It does not mint, persist, or validate a second identity.
Device login uses the existing `editor` disclosure scope and returns a full SSO
login token. That scope does not restrict backend data permissions. API-key
support exists in the client; its end-to-end gateway/SSO behavior remains untested
in this candidate.

Only an entirely unset environment credential falls back to stored login.
Explicitly blank or conflicting credentials and a damaged credential file fail
with a configuration error. Metadata and installation commands do not read that
file. Installation, upgrades and uninstallation preserve login and user files.

Optional endpoint configuration:

- `HIQ_EDITOR_API_URL` defaults to `https://x.hiqlcd.com/api/dataset`.
- `HIQ_EDITOR_SSO_USER_INFO_URL` defaults to
  `https://x.hiqlcd.com/api/sso/user/info/current`.

## Commands

```bash
hiq-editor doctor
hiq-editor doctor --offline --json
hiq-editor list
hiq-editor describe upr-import

hiq-editor datasources-list --json
hiq-editor processes-list --datasource GBA --scope mine --json
hiq-editor process-show --process-id <id> --json
hiq-editor flows-search --keyword carbon --flow-type ELEMENTARY_FLOW --json
hiq-editor product-categories-search --keyword 4912 --json

hiq-editor upr-preflight \
  --file-path /absolute/path/UPR.xlsx \
  --datasource GBA \
  --product-category-code 4912 \
  --json

hiq-editor upr-import \
  --file-path /absolute/path/UPR.xlsx \
  --datasource GBA \
  --product-category-code 4912 \
  --json

hiq-editor process-trial-calculate --process-id <id> --json
hiq-editor process-submit-review --process-id <id> --json
```

UPR preflight checks the basic-information LCI method against `CUT_OFF`, `CONSEQUENTIAL`, `CONSEQUENTIAL_LONG`, `APOS`, and `EN_15804` before any import writes. A passing preflight does not mean a dataset was created; use the import receipt and readback to establish the result. If upload or readback is uncertain, retain any known IDs and reconcile before retrying.

The stable domain surface is:

| Command | Aggregated behavior |
|---|---|
| `datasources-list` | Resolve SSO identity and list tenant datasources. |
| `processes-list` | Resolve datasource and query personal or tenant workspace. |
| `process-show` | Combine base info, management info, cores, and all item cards. |
| `flows-search` | Normalize native flow results into stable id/type/unit fields. |
| `product-categories-search` | Search CPC rows and read each category back to verify its code. |
| `upr-preflight` | Read-only workbook/datasource/identity preflight; reports resources that `upr-import` will create and never writes any Editor resource. |
| `upr-import` | Parse workbook, derive canonical process name, ensure tenant data-item identities and the reference product flow, import through the native API, require its backend-issued `processId`, and read that process back. |
| `process-update` | Atomically patch five descriptive fields under the server lock and verify readback. |
| `process-item-update` | Atomically patch an existing draft item quantity/description under the server lock, preserving its references, and verify readback. |
| `process-trial-calculate` | Validate current process, run check + calculation, and poll readback until calculated. |
| `process-submit-review` | Require calculated state, submit review, and confirm workflow state. |
| `drafts-list` | List the current account's draft-box drafts with version, workspace association and item counts. |
| `draft-show` | Read one draft's metadata and complete snapshot, or write `{draft_id, snapshot_version, data}` to `out_file`. |
| `draft-import-upr` | Resolve data items and the reference flow like `upr-import`, then parse the workbook into a new draft through `/processDraft/import`; the workspace is not written. |
| `draft-save` | Merge a partial patch into the latest snapshot and save it unvalidated through `/processDraft/saveOrSubmit` (`SAVE`), checking `snapshot_version`. |
| `draft-submit` | Submit the current snapshot (`SUBMIT`): the server validates required fields, creates or updates the associated workspace process and returns its `process_id`. |
| `draft-delete` | Soft-delete one of the current account's drafts and confirm it no longer lists. |

`call <command> --stdin` is available for trusted subprocess hosts that already
have a typed wrapper. It only accepts the commands above; there is no
arbitrary URL, SQL, or tool-name escape hatch.

Before importing, `upr-import` resolves every process-row data-item name with the
tenant-scoped exact-match API. Missing items are created through the Editor's native
data-item endpoint and then read back; duplicate names, unconfirmed creation, or an
import readback with a blank `elementId` stop the command. This keeps catalog writes
behind the fixed command instead of exposing them as an agent-controlled primitive.

`upr-import` fails closed unless the native import response contains
`data.processId`. It never infers a new dataset from names, timestamps, or a
workspace diff, so concurrent same-name imports cannot be confused.

The CLI consumes the native `DatasourceInfoVo` wire fields
`datasourceId`, `datasourceName`, `datasourceCode`. A malformed or unsupported
server response is an explicit upstream contract error. The server must supply
an authoritative `data.processId` before import readback can proceed.
End-to-end SSO/API-key authentication, account/organization ACLs and business
integration remain unverified. Verify the server contract and permissions in a
separately authorized environment before enabling business imports.

## Machine contract

Global `--json` writes one envelope to stdout:

```json
{"ok":true,"command":"process_show","text":"...","data":{"process":{"id":"..."}}}
```

Errors are written to stderr:

```json
{"ok":false,"kind":"validation","code":null,"message":"..."}
```

Exit codes: `0` success, `2` configuration/authentication, `3` validation,
`4` upstream contract failure, `5` transport failure, `1` unknown failure.

## Programmatic API (`@hiq-ai/hiq-editor/api`)

For hosts that run many users' work inside one long-lived process (Cortex's
cloud expert worker), spawning the CLI per call is the wrong shape: the CLI
loads its credential from the environment at the command boundary and caches
identity for that credential and endpoints. The library entry gives each caller
its own client instead.

```ts
import { createEditorClient, EditorClientError } from "@hiq-ai/hiq-editor/api";

const editor = createEditorClient({
  token: delegatedSsoToken,          // SSO access token or a Cortex delegation JWT; or `apiKey`
  signal: caseAbortSignal,           // optional: cancels every request of this client
  requestTimeoutMs: 60_000,          // optional (default 60s); importTimeoutMs defaults to 210s
});

const preflight = await editor.uprPreflight({ file_path, datasource: "GBA", product_category_code: "3421" });
const imported = await editor.uprImport({ file_path, datasource: "GBA", product_category_code: "3421" }, { signal, timeoutMs });
await editor.processTrialCalculate(imported.data.process_id as string);
```

API guarantees:

- **No environment, no login store.** The credential is the argument. `HIQ_EDITOR_*` variables are ignored.
- **One client = one identity.** SSO identity is resolved lazily once per client and never shared across clients, so a
  multi-tenant host can hold many clients side by side.
- **Cancellation everywhere.** Every method takes `{ signal, timeoutMs }`; the client-level `signal` aborts all in-flight
  requests (including the identity lookup) at once. Aborts and timeouts surface as `EditorClientError` of kind `transport`.
- **Same contract as the CLI.** `execute(name, input)` / `catalog()` use the same command names and zod schemas as
  `hiq-editor call` / `hiq-editor list --json`; results are the same `{ text, data }`; errors are the same
  `EditorClientError` kinds and codes the CLI maps to exit codes (`config`=2, `validation`=3, `upstream`=4, `transport`=5).

Typed methods: `datasourcesList`, `processesList`, `processShow`, `flowsSearch`, `productCategoriesSearch`,
`uprPreflight`, `uprImport`, `processUpdate`, `processItemUpdate`, `processTrialCalculate`, `processSubmitReview`,
`draftsList`, `draftShow`, `draftImportUpr`, `draftSave`, `draftSubmit`, `draftDelete`, plus `identity()`.

## MCP adapter

`hiq-editor-mcp` is an optional local adapter. It exposes the same command
schemas and calls the same local implementations. It does not connect to the
remote `/mcp/editor` endpoint and cannot expose arbitrary server tools.

```json
{
  "mcpServers": {
    "editor": {
      "command": "/absolute/path/to/hiq-editor-mcp",
      "env": { "HIQ_EDITOR_TOKEN": "<existing SSO token>" }
    }
  }
}
```

Use the complete native candidate's installed MCP entry for a host without
Node.js. On Windows this is `hiq-editor-mcp.cmd`. The npm entry continues to
require Node >=20. No external Agent, MCP settings, browser, JVM or backend is
bundled or silently configured; copy the Skill to another host with
`hiq-editor install-skill --directory /path/to/skills`.

## Development

```bash
npm install
npm test
npm run build
npm run build:bin
```

The version lives in `package.json`; `prebuild` stamps it into
`src/version.ts` for single-file binaries.

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE).
