# @hiq-ai/hiq-editor

HiQ Editor expert for a host Agent working with the HiQ LCA Dataset Editor.
Datasets go in as structured JSON (this tool's process document, or an openLCA
JSON-LD Process) and land in the Editor draft box. Every command publishes its
input and output JSON Schema. Its physical Skill guides the Editor operations. The CLI calls the Editor's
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

The **0.14.0 stable release** is available through HiQ Downloads. The
[installation guide](https://download.hiq.earth/cli/hiq-editor/install.md)
describes native installation and mandatory release receipts.
The [stable version receipt](https://download.hiq.earth/cli/hiq-editor/latest/latest.json)
selects the default installation and upgrade version. No GitHub account or
repository access is required to download or upgrade.
See [INSTALL.md](INSTALL.md) for host registration, exact-version downloads and
isolated installation. npm `latest` is 0.14.0; `next` remains the separate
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
hiq-editor list --json
hiq-editor describe draft-create --json

hiq-editor datasources-list --json
hiq-editor processes-list --datasource GBA --scope mine --json
hiq-editor process-show --process-id <id> --json
hiq-editor flows-search --keyword carbon --flow-type ELEMENTARY_FLOW --json
hiq-editor product-categories-search --keyword 4912 --json

hiq-editor draft-create --file /absolute/path/process.json --validate-only --json
hiq-editor draft-create --file /absolute/path/process.json --json
cat process.json | hiq-editor draft-create --stdin --json

hiq-editor draft-show --draft-id <id> --out-file /absolute/path/draft.json --json
hiq-editor draft-submit --draft-id <id> --json
hiq-editor process-trial-calculate --process-id <id> --json
hiq-editor process-submit-review --process-id <id> --json
```

The stable domain surface is:

| Command | Aggregated behavior |
|---|---|
| `datasources-list` | Resolve SSO identity and list tenant datasources. |
| `processes-list` | Resolve datasource and query personal or tenant workspace. |
| `process-show` | Combine base info, management info, cores, and all item cards. |
| `flows-search` | Normalize native flow results into stable id/type/unit fields. |
| `product-categories-search` | Search CPC rows and read each category back to verify its code. |
| `process-update` | Atomically patch five descriptive fields under the server lock and verify readback. |
| `process-item-update` | Atomically patch an existing draft item quantity/description under the server lock, preserving its references, and verify readback. |
| `process-trial-calculate` | Validate current process, run check + calculation, and poll readback until calculated. |
| `process-submit-review` | Require calculated state, submit review, and confirm workflow state. |
| `drafts-list` | List the current account's draft-box drafts with version, workspace association and item counts. |
| `draft-show` | Read one draft's metadata and complete snapshot, or write `{draft_id, snapshot_version, data}` to `out_file`. |
| `draft-create` | Validate a process document (or a mapped olca-schema Process) completely, check datasource, data items, reference flow, CPC and units read-only, then create missing data items and the reference flow, save a new draft and read every exchange back. `validate_only` stops before any write. |
| `draft-save` | Merge a partial patch into the latest snapshot and save it unvalidated through `/processDraft/saveOrSubmit` (`SAVE`), checking `snapshot_version`. |
| `draft-submit` | Submit the current snapshot (`SUBMIT`): the server validates required fields, creates or updates the associated workspace process and returns its `process_id`. |
| `draft-delete` | Soft-delete one of the current account's drafts and confirm it no longer lists. |

`call <command> --stdin` is available for trusted subprocess hosts that already
have a typed wrapper. It only accepts the commands above; there is no
arbitrary URL, SQL, or tool-name escape hatch.

## Process document

`draft-create` takes one JSON document: `datasource`, `product_category_code`,
`basic` (the Editor's basic information), `modeling` (modeling and validation)
and `exchanges` (one row per input or output: `data_item`, `category`, `value`,
`unit`, optional uncertainty, description, quality and background references).
Required fields and allowed values follow the Editor's official import template
and its field aliases. The schema ships as
`assets/hiq-editor/process-document.schema.json` beside the Skill and is published at
`https://download.hiq.earth/cli/hiq-editor/schemas/process-document.schema.json`;
`describe draft-create` prints it inside the command's input schema.

An openLCA JSON-LD Process (`"@type": "Process"`, olca-schema 2) is also
accepted. Name, description, location, validity dates, technology/geography
descriptions, intended application, use advice, completeness description,
`LCI_RESULT` type, Editor-label tags and the exchanges (flow name, amount, unit,
description; category from direction, flow type and the elementary-flow
compartment) are mapped. Every field without an Editor counterpart, and every
exchange whose category cannot be decided, is listed in `data.unmapped`; the
mapped document is returned in `data.document` so it can be completed and
submitted as a process document.

Validation never stops at the first problem: all of them come back at once in
`data.issues`, each with a JSON Pointer into the document and, for enumerated
fields, the allowed values. Unknown units, an incompatible or ambiguous reference
flow, an unresolved CPC code, duplicate data-item names and an unavailable
datasource are reported the same way before anything is written.

On write, missing data items and the reference product flow are created, then
the document is handed to the Editor's draft import, and the new draft is read
back row by row (`data.readback`). The workspace is not changed until
`draft-submit`. If the import does not confirm a draft, the error keeps the
created data items and reference flow in `data`; run `drafts-list` before
creating again.

## Machine contract

Global `--json` writes one envelope to stdout:

```json
{"ok":true,"command":"process_show","text":"...","data":{"process":{"id":"..."}}}
```

Errors are written to stderr:

```json
{"ok":false,"kind":"validation","code":"document_invalid","message":"...","data":{"issues":[{"pointer":"/basic/lci_method","message":"Required","allowed":["CUT_OFF","APOS","EN_15804","CONSEQUENTIAL","CONSEQUENTIAL_LONG"]}]}}
```

`list --json` and `describe COMMAND --json` return each command's `inputSchema`,
`outputSchema` (the success envelope) and the shared `errorSchema`.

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
  requestTimeoutMs: 60_000,          // optional (default 60s); importTimeoutMs (draft upload) defaults to 210s
});

const checked = await editor.draftCreate({ document, validate_only: true });
const created = await editor.draftCreate({ document }, { signal, timeoutMs });
const submitted = await editor.draftSubmit(created.data.draft_id as string);
await editor.processTrialCalculate(submitted.data.process_id as string);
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
`processUpdate`, `processItemUpdate`, `processTrialCalculate`, `processSubmitReview`,
`draftsList`, `draftShow`, `draftCreate`, `draftSave`, `draftSubmit`, `draftDelete`, plus `identity()`.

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
