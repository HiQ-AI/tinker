# @hiq-ai/hiq-editor

HiQ Editor expert for a host Agent working with the HiQ LCA Dataset Editor.
Datasets go in as structured JSON (this tool's process document, or an openLCA
JSON-LD Process) and land in the Editor draft box. Every command publishes its
input and output JSON Schema. Its physical Skill guides the Editor operations. The CLI calls the Editor's
native Spring Boot API through the existing APISIX route; it does not use MCP as
its transport. An optional stdio MCP adapter exposes the stable domain commands
except `person-create`, `source-create` and `source-attach` to third-party MCP hosts.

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
readback. CLI and API share a catalog and implementation; MCP exposes the same
implementation for its subset of that catalog.

## Install

Stable releases are available through HiQ Downloads. The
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
- `HIQ_EDITOR_API_KEY`: personal API key issued by HiQ SSO; it acts as that account.
- `hiq-editor login`: interactive device login for a standalone installation.
- `hiq-editor login --api-key`: the same approval, then stores a personal API key
  instead of the SSO session, so unattended agents keep working after the session
  expires or the account signs in elsewhere.

The CLI sends the credential as `Authorization: Bearer …` without cookies. It first calls
`/api/sso/user/info/current` to resolve the authenticated `userId`, then sends the
same credential plus `userId` to the native Editor API. Device login uses the
existing `editor` disclosure scope and returns a full SSO login token. That scope
does not restrict backend data permissions.

Only an entirely unset environment credential falls back to stored login.
Explicitly blank or conflicting credentials and a damaged credential file fail
with a configuration error. Metadata and installation commands do not read that
file. Installation, upgrades and uninstallation preserve login and user files.
For a standalone installation, confirm your authorization scope before running
`hiq-editor login`. Host-injected environment credentials take priority over that
login. Never share passwords, tokens, or device authorization links.

`hiq-editor doctor --json` reports failures at `config`, `sso_identity`, or
`editor_datasources`, with a suggested next step. Successful checks report the
number of accessible datasources.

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
hiq-editor process-show --process-ids <id1>,<id2> --json
hiq-editor flow-properties-list --flow-id "$FLOW_ID" --json
hiq-editor flows-search --keyword 电力 --flow-type PRODUCT_FLOW --cursor 2 --json
hiq-editor data-items-search --keyword 电力 --page-size 20 --json
hiq-editor product-categories-search --keyword 4912 --json

hiq-editor draft-create --file /absolute/path/process.json --validate-only --json
hiq-editor draft-create --file /absolute/path/process.json --json
cat process.json | hiq-editor draft-create --stdin --json

hiq-editor draft-show --draft-id <id> --out-file /absolute/path/draft.json --json
hiq-editor draft-save --draft-id <id> --snapshot-version 3 --set 'basicInformation.descriptionGeneral=Updated text' --json
hiq-editor draft-submit --draft-id <id> --validate-only --json
hiq-editor draft-submit --draft-id <id> --json
hiq-editor process-trial-calculate --process-id <id> --json
hiq-editor process-submit-review --process-id <id> --json
```

| Command | Behavior |
|---|---|
| `datasources-list` | Workspace datasources only, not licensed background versions. |
| `background-locate --datasource-code CODE --data-version VERSION --process-id RECORD_ID --process-uuid ACTIVITY_UUID --system-model MODEL --json` | Verify the original background reference without reading exchanges. Only `data.found=true` returns a reference flow and unit. Otherwise check `data.reason`; never guess another version. |
| `processes-list` | Personal or tenant workspace processes of one datasource (id or name). |
| `process-show` | Exchange table for one or more workspace processes; `--full` returns the raw process sections. |
| `dictionary-search` | Query a dictionary code such as `technical_level`, `location`, or an industry classification. |
| `flow-properties-list` | Read properties by flow ID with BASIC_FLOW view permission. |
| `flows-search` | Flows by name with id, type, category and unit. |
| `data-items-search` | Read-only data item candidates by name, with string IDs. |
| `source-create` / `source-attach` | Create a source or upload local evidence after confirmation. |
| `source-show` | Inspect source and attachment. |
| `source-search` / `sources-search` | Read-only source candidates by title, optionally filtered by classification. |
| `persons-search` | Read-only person contact candidates by name or exact email with selector details. |
| `person-create` | Create a person contact after explicit confirmation, then list candidates for manual identification. |
| `product-categories-search` | CPC categories by name or code, each read back to verify its code. |
| `drafts-list` | The account's drafts with version, workspace link, current status and item counts. |
| `draft-show` | Read one or more drafts and select dotted snapshot paths with `--fields`. |
| `draft-upr-convert` | Convert a UPR workbook to process JSON offline. |
| `draft-export`, `process-export` | Save draft or workspace data as process JSON. |
| `draft-upr-check` | Read-only XLSX sheet, account and datasource check. |
| `draft-upr-import` | Upload an XLSX as a new personal draft using `/processDraft/import`. |
| `draft-upr-receipt` | Check the current account’s workbook import by request ID without a new upload. |
| `review-history` | Read visible approval statuses and submission times by workspace process ID. |
| `review-status` | Read your submission status and responsibility counts by application ID. |
| `draft-create` | `POST /processDraft/create`: the Editor resolves every name and returns all problems at once; missing data items and the reference flow are created, the draft is saved idempotently by `request_id` and read back row by row. |
| `draft-save` | Save a patch or scalar `--set` assignments; return saved field changes and submit preflight. |
| `draft-submit` | `POST /processDraft/validate/{id}` for the Editor's submit problems, then `SUBMIT`, which creates or updates the workspace process. |
| `draft-delete` | Delete one draft and confirm it is gone. |
| `process-update` | Patch five descriptive fields of a draft-status process under the server lock and read back. |
| `process-item-update` | Patch an item's value, description, scores or background under the server lock and read back. |
| `process-trial-calculate` | Check even for validation and reuse. Blocking messages stop calculation; warnings appear in `check_warning`. |
| `market-options` | List enabled plans, or locations with `--plan-id ID`. |
| `market-expand` | Preview a plan for selected locations and source system model; `--confirm` saves and calculates successful targets. |
| `process-submit-review` | Submit a calculated process for review and confirm its state. |

Conventions shared by every command:

- **Inputs.** Scalars are flags. Objects are JSON in the flag, `@/absolute/path.json`, or `--stdin` for the
  command's `document` or `patch`. `call <command> --stdin` takes the whole input as one JSON object.
- **Lists** return `items`, `total` and `next_cursor`; `--cursor` reads the next page, `--all` reads every page,
  `--fields` selects item fields and `--where` keeps items whose fields equal the given values.
- **Writes** other than `draft-upr-import` take `--validate-only` and report what would change without writing
  (`data.written: false`). The checks depend on the command: `draft-save` previews
  the client-side merge, while `draft-submit` runs the Editor's submit validation.
  Those writes return `data.written: true`; use `draft-show` to read a saved snapshot.
- **Errors** carry a machine `code`, every input problem in `data.issues` (JSON Pointer, code, message, `allowed`
  values or name candidates) and `data.next`, the commands to run next — for a write whose outcome is unknown, the
  read-only command that shows what happened.
- **describe** prints parameters, an example and key return fields. `describe drafts share` documents the share command.
- **list** prints command names and short descriptions. Add `--schema --json` to `list` or `describe COMMAND` for the full domain schemas.

### Use JSON to edit a process

Choose one input and a new absolute output path:

```bash
hiq-editor draft-upr-convert --file /work/upr.xlsx --datasource HiQLCD --out-file /work/process.json --json
hiq-editor draft-export --draft-id ID --out-file /work/process.json --json
hiq-editor process-export --process-id ID --out-file /work/process.json --json
```

Conversion is offline. Exports read the Editor. `draft-show --out-file` saves a snapshot, not a process document.
For all three commands, `ok: true` (exit 0) means the file was written, even for an incomplete document.
Fix `data.issues` in that file, then run `data.next` to validate it with the Editor.
`ok: false` (nonzero exit) means no completed export. Check the input and choose a new, writable output path.
Review `data.unmapped` before editing: workbook cells use sheet and 1-based row/column; exports use field pointers.
P- sheets become one exchange table. Restore missing modeling fields before validation.

For each background exchange, copy `datasetRef` from `environmental-data search` unchanged. The CLI runs `environmental-data lookup` on PATH and uses the returned `id`, `source.version` and `systemModel.code`.
Alternatively supply all three as `background_id`, `data_version`, `system_model` instead of `datasetRef`. Exports include the coordinates returned by the Editor.
An ID alone can match several versions. For `background_data_ambiguous`, choose the intended pair from `data.issues[].allowed`; for `background_data_not_found`, repeat the search. Check `data.readback.rows[].differences` after creation.

```bash
hiq-editor draft-create --file /work/process.json --validate-only --json
hiq-editor draft-create --file /work/process.json --json
hiq-editor draft-show --draft-id RETURNED_ID --json
```

Fix `data.issues` before creating a draft. Compare the returned exchanges and sources with the edited document.

### Direct workbook upload

Use this only when the requester supplied only a workbook and explicitly wants the Editor's native import.

Use your existing account credential with `hiq-editor login`, `HIQ_EDITOR_TOKEN`, or
`HIQ_EDITOR_API_KEY`. Select a datasource already authorized for your account:
Browser login does not automatically supply credentials to the CLI. For UAT, set
both endpoint variables to the authorized UAT API and SSO endpoints before using
the test account's CLI credential; environment credentials override stored login.

```bash
hiq-editor datasources-list --json
hiq-editor draft-upr-check --file /absolute/path/upr.xlsx --datasource <id-or-name> --json
hiq-editor draft-upr-import --file /absolute/path/upr.xlsx --datasource <id-or-name> --json
hiq-editor draft-show --draft-id <returned-draft-id> --json
```

The read-only check opens the XLSX, requires a `基本信息` or `Basic Information`
sheet, lists the optional modeling and `P-` sheets, resolves the current identity
and checks the datasource against the returned datasource list. It does not validate
cell values, references, business rules, server import validation or finer-grained
datasource authorization. The author checks the project's data and business content.

Import is a separate write: the Editor parses the workbook and saves a new draft,
and may also write related resources. It does not submit to the workspace. The
result contains the request ID, draft ID and snapshot. If the outcome is unknown,
run the returned `hiq-editor draft-upr-receipt --request-id <id> --json`. A missing
receipt means no draft is currently visible for that request. The lookup does not
repeat the upload.

To find a data item ID, run `hiq-editor data-items-search --keyword NAME --page-size 20 --json`.
The result's `data.items` contains every candidate on the page as `{ "id": "...", "name": "..." }`;
`id` is a string data item ID, not a flow ID or a process ID. `data.total` is the
upstream count and `data.next_cursor` is the next page cursor or `null`. For the
next page, run `hiq-editor data-items-search --keyword NAME --page-size 20 --cursor 2 --json`
using the returned cursor. An empty page has `items: []`; same-name candidates
remain separate for manual identification. `--all` reads all pages. The search
uses the current account and the Editor selector's filtering and reports upstream errors.

To find a person contact, run `hiq-editor persons-search --name NAME --json` or
`hiq-editor persons-search --email EMAIL --json`. With both flags, both conditions
must match. Email matching ignores case and surrounding input whitespace.
The read-only result contains each candidate's ID, name, `person` type,
company, address, telephone, fax and email, plus pagination. Examine all pages
and use only the contact confirmed by the user; identical names remain separate
candidates. The query uses the current account and preserves upstream errors.

Creating a contact is a separate write, not a link to an existing account. Only
create one when the person explicitly decides to do so, supplies the fields,
and executes the production write with their own identity. This command is not
available as an MCP tool. Validate input without writing, then explicitly
confirm the creation:

```sh
hiq-editor person-create --name NAME --company-name COMPANY --validate-only --json
hiq-editor person-create --name NAME --company-name COMPANY --confirm --json
```

Optional fields are `--address`, `--telephone`, `--telefax` and `--email`.
The current account is used; an upstream refusal is reported without changing
identity. The creation receipt contains no contact ID. The command shows the
first page of read-only search candidates, not a selected or proven new ID;
use `persons-search` and its pagination to inspect all candidates. Only the
person can confirm which contact corresponds to them. If a request times out
or its result is uncertain, do not repeat it; first search and verify the
candidates. Creation and searching do not modify a draft.

For a confirmed person, the Editor maps the ID and name to
`managementInformation.dataSetGeneratorId` / `dataSetGenerator` or
`dataSetDocumentorId` / `dataSetDocumentor`, with the corresponding
`dataSetGeneratorType` or `dataSetDocumentorType` set to `"0"` for a person.
For owners, `ownerContactId` and `ownerContactName` are JSON array strings in
matching order, for example `"[\"id1\",\"id2\"]"` and
`"[\"name1\",\"name2\"]"`. Searching neither selects a candidate nor modifies a
draft; a result does not establish who is responsible for a dataset.

Download the original evidence locally. Search first, create only if missing,
then upload the original and verify `data.source.attachment`:

```sh
hiq-editor source-search --title Report --json
hiq-editor source-create --title Report --classification REFERENCE_CITATION --first-author Publisher --publication-type MONOGRAPH --confirm --json
hiq-editor source-attach --source-id ID --file /absolute/path/report.pdf --confirm --json
hiq-editor source-show --source-id ID --json
```

Set `source_id` on every exchange (comma-separated for multiple UUIDs).
`description` alone is not a citation. Check `data.readback.all_match`:
`rows` compares each saved `sourceId`, and `source_infos` compares the
unique references with the process `sourceInfos`.

Search all visible sources by title, or filter by a classification:

```sh
hiq-editor sources-search --title "report" --json
hiq-editor sources-search --title "ILCD" --classification DATA_SET_FORMATS --json
```

Supported classifications are `PUBLICATIONS_AND_COMMUNICATIONS`, `COMPLIANCE_SYSTEMS`,
`DATA_SET_FORMATS`, `DATABASES`, `IMAGES`, `REFERENCE_CITATION`, and
`OTHER_SOURCE_TYPE`. Use `DATA_SET_FORMATS` to find a format source for
`managementInformation.dataSetFormatSourceId`.

The results include the source ID, title, classification, source reference
(`first_author`) and publication type to distinguish candidates. Classification
is null when the source has none. Check all
pages and select the confirmed source yourself; the command never selects an ID
or modifies a draft. The query uses the signed-in account and preserves the
Editor API's access decisions and errors.

Use `hiq-editor review-history --process-id <workspace-process-id> --json` to read
`approval_status` and `approval_submitted_at` from visible applications. The time
is the application record’s first submission in Beijing time, not workspace
submission or a later resubmission.

With your own Editor login, use `hiq-editor review-status --application-id <application_id> --json`
with an ID from `review-history`. Assigned reviewers and administrators can read
`approval_status`, `current_round`, `submitted_by_me`, `completed_responsibilities`
and `required_responsibilities`. A local draft is not a formal submission.
`submitted_by_me` is null for an unassigned administrator. Prior final decisions
can count toward completion without a new submission this round.

## Change one item's upstream

For `process-item-update --patch`, use `{"background":{"background_id":"<workspace-process-id>"}}` to select an upstream in the same datasource. For `draft-save --patch`, put the same `background` inside `item_background` alongside `group_index` and `item_index` and pass `--snapshot-version`. To select a published dataset, include both `data_version` and `system_model` inside `background`. An ID alone never searches published datasets.

Changing the upstream ID or switching between workspace and published data selects the new upstream's reference flow. To choose a specific workspace by-product instead, use `--patch '{"flow":"<flow-id>","background":{"background_id":"<workspace-process-id>"}}'`. Reselecting the same workspace upstream preserves a valid by-product. Changing only the version or model does not replace the flow. Use `--validate-only` first to see the selected flow without saving. To change units, include both `unitId` and `val`; no quantity is converted automatically.

## Management information times

`data.managementInformation.createTime` and `updateTime` are management
information fields in the draft snapshot, distinct from draft `metadata`
timestamps (including the `saved_at` summary derived from `metadata.updateTime`).
The backend declares both management fields as dates with Jackson format
`yyyy-MM-dd HH:mm:ss` and timezone `GMT+8`.

When the web draft editor saves or submits, it fills a missing or empty
`createTime` and overwrites `updateTime` with the current UTC time formatted
to seconds, without a timezone suffix. The backend parses that string as
GMT+8: for example, `2026-12-05T12:00:00Z` becomes `2026-12-05 12:00:00`,
which represents `2026-12-05T04:00:00Z` when parsed as GMT+8. This is an
eight-hour difference in the represented instant, not a timezone conversion;
an existing nonempty `createTime` keeps its previous value.

`draft-save` instead reads the latest snapshot, recursively merges object
patches and sends the merged data to the backend. It does not assign either
management time automatically; omitted fields remain from the snapshot and
explicit patch values are sent as supplied. On workspace submission, the
management information save path uses the process creation time and a
server-generated last-change time for workspace readback rather than writing
these two request values to the workspace management record.

## Complete a draft's flow

In a `draft-show` snapshot, each `uprProcessData` group contains a
`processDataList` array. For a row whose flow you have independently verified,
write the same flow ID into both `flow` and `lciElementId`. These fields are
stored independently: saving does not synchronize them. Submit validation reports
`/flow` missing only when both are empty, and requires `unitGroupId` when
`lciElementId` is present. Actual submission uses `lciElementId` to resolve the
flow and checks its unit group; check the row's `unitId` and `unitGroupId` against
the chosen flow. Products and byproducts require a valid product or waste flow.
The workspace process readback copies the two fields separately and uses
`lciElementId` to assemble flow details. A passing precheck does not guarantee a
successful submission.

`draft-save` recursively merges objects, but replaces arrays in full, including
`uprProcessData` and `processDataList`. Preserve every group, row, ID, association
and other field that should remain. Saving changes only the draft snapshot;
submitting an existing workspace process reconciles the complete snapshot and
can delete omitted groups and rows. Changing a flow can also remove existing flow
property associations.

The following Bash example requires `python3` and `vi`. Use your own draft
and a flow ID you have verified for each target row. Use the pointers from
`draft-submit --validate-only` to locate rows, not to infer their flows. The
example saves the draft but does not submit it.

```bash
set -e
umask 077
read -r -p 'Your draft ID: ' DRAFT_ID
WORK_DIR="$(mktemp -d)"
SNAPSHOT="$WORK_DIR/snapshot.json"
PATCH="$WORK_DIR/patch.json"
hiq-editor draft-show --draft-id "$DRAFT_ID" --out-file "$SNAPSHOT" --json
python3 -I -c '
import json, sys
with open(sys.argv[1], encoding="utf-8") as f:
    snapshot = json.load(f)
with open(sys.argv[2], "w", encoding="utf-8") as f:
    json.dump({"uprProcessData": snapshot["data"]["uprProcessData"]}, f,
              ensure_ascii=False, indent=2)
    f.write("\n")
' "$SNAPSHOT" "$PATCH"
printf '%s\n' 'Edit the target rows and retain the complete arrays.'
vi "$PATCH"
VERSION="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["snapshot_version"])' "$SNAPSHOT")"
hiq-editor draft-save --draft-id "$DRAFT_ID" --snapshot-version "$VERSION" \
  --patch "@$PATCH" --validate-only --json
read -r -p 'After checking the full arrays and preview, type yes to save: ' CONFIRM
if [ "$CONFIRM" != yes ]; then exit 1; fi
hiq-editor draft-save --draft-id "$DRAFT_ID" --snapshot-version "$VERSION" \
  --patch "@$PATCH" --json
hiq-editor draft-show --draft-id "$DRAFT_ID" --out-file "$WORK_DIR/after.json" --json
printf 'Compare %s and %s, including version, target fields and unchanged rows.\n' "$SNAPSHOT" "$WORK_DIR/after.json"
read -r -p 'After comparing the snapshots, press Enter for submit precheck: ' _
hiq-editor draft-submit --draft-id "$DRAFT_ID" --validate-only --json
```

The save preview only merges locally; it does not perform submit validation.
The final command validates the saved snapshot and reports remaining issues as
JSON Pointers. Compare the saved snapshot with the original and confirm both
flow fields, unchanged rows and the incremented `snapshot_version`; a workspace
`process-show` cannot substitute for draft readback. On a version conflict, read
again and rebuild the patch from the new snapshot. If the save outcome is unknown,
read the draft and compare its version and fields before retrying. Actual
`draft-submit` is a separate workspace write.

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

`list --schema --json` returns the full domain command catalog.
`describe COMMAND --schema --json` includes its `errorSchema`.

Exit codes: `0` success, `2` configuration/authentication, `3` validation,
`4` upstream contract failure, `5` transport failure, `1` unknown failure.

### Working with several records

- `processes-list --keywords glass,steel` combines matches by process ID. Keywords
  match the process name or reference product. The default row is `id`, `name`,
  `status`, `location`; add `--fields` for more fields such as `reference_product`.
- `process-show --process-ids ID1,ID2` and `draft-show --draft-ids ID1,ID2` return
  `data.results` in input order, including per-ID errors. The process exchange table
  shows upstream names already present on the workspace exchange. It does not
  load licensed background details.
- `draft-show --draft-id ID --fields basicInformation.descriptionGeneral` returns
  the selected values keyed by path, with absent paths in `missing_fields`.
- Repeat `draft-save --set section.field=value` for scalar changes. Use `--patch`
  for objects or arrays. Saving returns `changes` from the confirmed snapshot and
  `preflight`; an unavailable preflight leaves the confirmed save intact.
- `draft-submit --validate-only` exits 0 when validation runs, including when the
  draft is blocked. Read `data.preflight.status` and `issues`; request failures still
  exit nonzero. For example, query options with `dictionary-search --menu technical_level`,
  `--menu location --keyword NAME`, or `--menu industry-classification` followed by
  `--menu industry --classification-id ID`.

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
  `hiq-editor call` / `hiq-editor list --schema --json`; results are the same `{ text, data }`; errors are the same
  `EditorClientError` kinds and codes the CLI maps to exit codes (`config`=2, `validation`=3, `upstream`=4, `transport`=5).

Typed methods: `datasourcesList`, `processesList`, `processShow`, `flowsSearch`, `flowPropertiesList`, `sourcesSearch`, `personsSearch`, `productCategoriesSearch`,
`processUpdate`, `processItemUpdate`, `processTrialCalculate`, `processSubmitReview`,
`draftsList`, `draftShow`, `draftCreate`, `draftSave`, `draftSubmit`, `draftDelete`, plus `identity()`. Each takes the
command's input object.

## MCP adapter

`hiq-editor-mcp` is an optional local adapter. Its tools use the same command
schemas and local implementations as the CLI, except that `person_create`, `source_create` and `source_attach` are
not exposed or callable through MCP. It does not connect to the remote
`/mcp/editor` endpoint and cannot expose arbitrary server tools.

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
