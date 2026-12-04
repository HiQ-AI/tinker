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

The **1.0.2 stable release** is available through HiQ Downloads. The
[installation guide](https://download.hiq.earth/cli/hiq-editor/install.md)
describes native installation and mandatory release receipts.
The [stable version receipt](https://download.hiq.earth/cli/hiq-editor/latest/latest.json)
selects the default installation and upgrade version. No GitHub account or
repository access is required to download or upgrade.
See [INSTALL.md](INSTALL.md) for host registration, exact-version downloads and
isolated installation.

```bash
curl -fsSL https://download.hiq.earth/cli/hiq-editor/install.sh | sh
```

```powershell
irm https://download.hiq.earth/cli/hiq-editor/install.ps1 | iex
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

hiq-editor datasources-list --fields id,name --json
hiq-editor processes-list --datasource HiQLCD --where '{"calculated":false}' --all --json
hiq-editor process-show --process-id <id> --json
hiq-editor flows-search --keyword 电力 --flow-type PRODUCT_FLOW --cursor 2 --json
hiq-editor product-categories-search --keyword 4912 --json

hiq-editor draft-create --file /absolute/path/process.json --validate-only --json
hiq-editor draft-create --file /absolute/path/process.json --json
cat process.json | hiq-editor draft-create --stdin --json

hiq-editor draft-show --draft-id <id> --out-file /absolute/path/draft.json --json
hiq-editor draft-save --draft-id <id> --snapshot-version 3 --patch @/absolute/path/patch.json --json
hiq-editor draft-submit --draft-id <id> --validate-only --json
hiq-editor draft-submit --draft-id <id> --json
hiq-editor process-trial-calculate --process-id <id> --json
hiq-editor process-submit-review --process-id <id> --json
```

| Command | Behavior |
|---|---|
| `datasources-list` | The signed-in account and its datasources. |
| `processes-list` | Personal or tenant workspace processes of one datasource (id or name). |
| `process-show` | Base info, management info, cores and all items of one process. |
| `flows-search` | Flows by name with id, type, category and unit. |
| `sources-search` | Read-only format-source candidates by title and explicit classification. |
| `product-categories-search` | CPC categories by name or code, each read back to verify its code. |
| `drafts-list` | The account's drafts with version, workspace link and item counts. |
| `draft-show` | One draft's metadata and snapshot, or the snapshot written to `out_file`. |
| `draft-create` | `POST /processDraft/create`: the Editor resolves every name and returns all problems at once; missing data items and the reference flow are created, the draft is saved idempotently by `request_id` and read back row by row. |
| `draft-save` | Merge a partial patch into the latest snapshot and save it, checking `snapshot_version`. |
| `draft-submit` | `POST /processDraft/validate/{id}` for the Editor's submit problems, then `SUBMIT`, which creates or updates the workspace process. |
| `draft-delete` | Delete one draft and confirm it is gone. |
| `process-update` | Patch five descriptive fields of a draft-status process under the server lock and read back. |
| `process-item-update` | Patch an item's value or description under the server lock and read back. |
| `process-trial-calculate` | Check, calculate and poll until the process reads as calculated. |
| `process-submit-review` | Submit a calculated process for review and confirm its state. |

Conventions shared by every command:

- **Inputs.** Scalars are flags. Objects are JSON in the flag, `@/absolute/path.json`, or `--stdin` for the
  command's `document` or `patch`. `call <command> --stdin` takes the whole input as one JSON object.
- **Lists** return `items`, `total` and `next_cursor`; `--cursor` reads the next page, `--all` reads every page,
  `--fields` selects item fields and `--where` keeps items whose fields equal the given values.
- **Writes** take `--validate-only`, which runs every check and reports what would change
  (`data.written: false`); a real write returns `data.written: true` with a readback.
- **Errors** carry a machine `code`, every input problem in `data.issues` (JSON Pointer, code, message, `allowed`
  values or name candidates) and `data.next`, the commands to run next — for a write whose outcome is unknown, the
  read-only command that shows what happened.
- **describe** prints the input schema, output schema, error schema and a minimal example.

To find a format source for `managementInformation.dataSetFormatSourceId`, search by
title and explicitly specify the classification:

```sh
hiq-editor sources-search --title "ILCD" --classification DATA_SET_FORMATS --json
```

The results include the source ID, title, classification, source reference
(`first_author`) and publication type to distinguish candidates. Check all
pages and select the confirmed source yourself; the command never selects an ID
or modifies a draft. The query uses the signed-in account and preserves the
Editor API's access decisions and errors.

## Process document

`draft-create` takes one JSON document: `datasource`, `product_category_code`,
`basic` (the Editor's basic information), `modeling` (modeling and validation)
and `exchanges` (one row per input or output: `data_item`, `category`, `value`,
`unit`, optional uncertainty, description, quality and background references).
The schema ships as `assets/hiq-editor/process-document.schema.json` beside the
Skill and is published at
`https://download.hiq.earth/cli/hiq-editor/schemas/process-document.schema.json`.
The Editor resolves locations, units, data items and dictionary values by name
with the same parser as its web import.

An openLCA JSON-LD Process (`"@type": "Process"`, olca-schema 2) is also
accepted. Name, description, location, validity dates, technology/geography
descriptions, intended application, use advice, completeness description,
`LCI_RESULT` type, Editor-label tags and the exchanges (flow name, amount, unit,
description; category from direction, flow type and the elementary-flow
compartment) are mapped. Every field without an Editor counterpart, and every
exchange whose category cannot be decided, is listed in `data.unmapped`; the
mapped document is returned in `data.document`.

## Machine contract

Global `--json` writes one envelope to stdout:

```json
{"ok":true,"command":"process_show","text":"...","data":{"process":{"id":"..."}}}
```

Errors are written to stderr:

```json
{"ok":false,"kind":"validation","code":"document_invalid","message":"...","data":{"issues":[{"pointer":"/exchanges/1/unit","code":"unit_not_found","message":"...","allowed":["kWh"]}],"next":["hiq-editor describe draft-create --json"]}}
```

`list --json` and `describe COMMAND --json` return each command's `inputSchema`,
`outputSchema` (the success envelope), `example` and the shared `errorSchema`.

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
  requestTimeoutMs: 60_000,          // optional (default 60s)
});

const checked = await editor.draftCreate({ document, validate_only: true });
const created = await editor.draftCreate({ document }, { signal, timeoutMs });
const submitted = await editor.draftSubmit({ draft_id: created.data.draft_id as string });
await editor.processTrialCalculate({ process_id: submitted.data.process_id as string });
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

Typed methods: `datasourcesList`, `processesList`, `processShow`, `flowsSearch`, `sourcesSearch`, `productCategoriesSearch`,
`processUpdate`, `processItemUpdate`, `processTrialCalculate`, `processSubmitReview`,
`draftsList`, `draftShow`, `draftCreate`, `draftSave`, `draftSubmit`, `draftDelete`, plus `identity()`. Each takes the
command's input object.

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
Node.js. On Windows this is `hiq-editor-mcp.cmd`. No external Agent, MCP settings, browser, JVM or backend is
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
