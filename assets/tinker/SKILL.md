---
name: tinker
description: Put an LCA dataset into the HiQ Editor through the tinker CLI or its stdio MCP tools - write a JSON process document (or bring an openLCA JSON-LD Process), validate it, create a draft-box draft, fix and submit it to the workspace, trial-calculate it and, with explicit authorization, submit it for review. Use the CLI to create or revoke an expiring draft share link.
---

# HiQ Editor expert

Work through the installed `tinker` CLI or the matching `hiq-editor-mcp`
tools; shared commands have the same inputs and results. `person-create`, `source-create` and `source-attach` are not
available through MCP.

## Installation and account

Install [Tinker](https://download.hiq.earth/cli/tinker/install.md) if missing. The old `hiq-editor` launcher forwards to `tinker`. Check the installation with `tinker doctor --offline`.

Run `tinker whoami --json` before a write. Match the user, tenant, assistant and target datasource to the task. Use `tinker login` for a person or `tinker login --agent` for an assistant. The owner confirms the device and chooses the organization in the browser. Drafts require an enterprise identity. To change identity, use `tinker logout` and sign in again.

Device credentials rotate in `~/.config/tinker/credentials.json` (0600). Sign in again after an old SSO login. An existing personal key in `HIQ_EDITOR_API_KEY` or a host credential in `HIQ_EDITOR_TOKEN` takes priority; use only one. Keep credentials and device codes out of chat.

The issuer defaults to `https://x.hiqlcd.com/oidc`. For UAT, set `HIQ_EDITOR_OAUTH_URL`, `HIQ_EDITOR_API_URL` and `HIQ_EDITOR_SSO_USER_INFO_URL` for the same environment.

## How domain commands work

- `tinker list --json` lists the commands. `tinker describe COMMAND --json`
  gives its `inputSchema`, `outputSchema`, `errorSchema` and a minimal `example`.
  Read it instead of guessing fields.
- Pass `--json` on every call. Success is one envelope on stdout,
  `{ok, command, text, data}`; failure is one on stderr, `{ok:false, kind, code, message, data}`,
  with exit code 2 config, 3 validation, 4 upstream, 5 transport.
- Scalars are flags (`--draft-id`, `--page-size`). Objects are JSON in the flag,
  `@/absolute/path.json`, or `--stdin` for the command's document or patch.
  `tinker call COMMAND --stdin` takes the whole input as one JSON object.
- A failure lists every input problem in `data.issues`: a JSON Pointer, a
  `code`, the message and, where the Editor knows them, `allowed` values or
  name candidates. `data.next` names the command to run next: how to fix the
  input, or the read-only command that shows what a write actually did.
- Datasources, locations, units, data items, categories and dictionary values
  are given by name; a name the Editor does not know comes back with candidates.

## Families

| Task | Command | Key fields |
|---|---|---|
| Check exchanges of several processes | `process-show --process-ids ID1,ID2` | `results[].process`, `exchanges`, per-ID errors |
| Verify a background reference | `background-locate --datasource-code CODE --data-version VERSION --process-id RECORD_ID --process-uuid ACTIVITY_UUID --system-model MODEL --json` | Check `data.found` before using `reference_flow_id` and `reference_unit`. If false, report `reason`; do not substitute another version. |
| Search by name or reference product | `processes-list --datasource NAME --keywords WORD1,WORD2` | `items[].id`, `name`, `status`, `location` |
| Inspect selected draft fields | `draft-show --draft-ids ID1,ID2 --fields basicInformation.descriptionGeneral` | `results[].draft`, `data`, `missing_fields` |
| Save a simple field change | `draft-save --draft-id ID --set 'basicInformation.descriptionGeneral=TEXT'` | `snapshot_version`, `changes`, `preflight` |
| Find a dictionary value | `dictionary-search --menu technical_level` | `items[].id`, `code`, `name` |
| Check if a saved draft can submit | `draft-submit --draft-id ID --validate-only` | `preflight.status`, `preflight.issues` |

Check `preflight.status` even when `--validate-only` exits 0. Use `process-show --full`
when raw sections are necessary. The exchange summary does not look up licensed
background details. `describe drafts share` shows the share link command.

**Flow units** — Run `tinker flow-properties-list --flow-id "$FLOW_ID" --json` with the flow `id` from `flows-search` (requires BASIC_FLOW view). On the `is_reference: true` item use `associated_unit_group_id` for `flows-search --unit-group-id`. If null, the group is unknown; `unit_group_id` belongs to the property itself.

**Lists** — `datasources-list`, `processes-list`, `flows-search`, `data-items-search`,
`product-categories-search`, `sources-search`, `persons-search`, `drafts-list`. Each returns `data.items`,
`data.total` and `data.next_cursor`. Pass `--cursor` for the next page or
`--all` for every page. `--fields id,name` keeps only those fields;
`--where '{"calculated":false}'` keeps items whose fields equal those values.
For data item IDs, use `data-items-search --keyword NAME --json` and inspect
all candidates. Each `id` is a string data item ID, not a flow or process ID.

For `background-locate`, use `dataSource`, `dataVersion`, `upElementId`, `upElementUuid` and `upElementSystemModel` from the same reference. If the version is missing, use `source.version` from `environmental-data lookup` of the original `datasetRef`. Never pass `null` or pick the latest version for an ID.

**Reads** — `process-show`, `draft-show`, `draft-upr-check`. `draft-show --out-file ABS_PATH`
writes `{draft_id, snapshot_version, data}` to a file instead of returning it.

**Writes** — `draft-upr-import`, `draft-create`, `draft-save`, `draft-submit`, `draft-delete`,
`process-update`, `process-item-update`, `process-trial-calculate`,
`process-submit-review`. Except for `draft-upr-import`, writes take `--validate-only` and write nothing
(`data.written: false`). Checks depend on the command: `draft-save` previews the
client-side merge; `draft-submit` runs the Editor's submit validation. Those writes
return `data.written: true`; use `draft-show` to read a saved snapshot.
When a write's outcome is unknown, read it back before repeating it.

For markets, run `market-options --json`, then `market-options --plan-id PLAN --json`.
Preview with `market-expand --plan-id PLAN --process-ids P1,P2 --location-ids L1,L2 --system-model CUT_OFF --json`.
Use the requested source model. Inspect `data.results` for each process/location. Add `--confirm` only after approval;
for updates include `--update-ids M1,M2` with the approved existing market IDs. Inspect each status, not just `ok`.
For `pending` or uncertain writes check `process-show --process-id MARKET_ID --json` and the editor log first.
After a confirmed calculation failure, run only `process-trial-calculate --process-id MARKET_ID --json` using `market_id`.
Never rerun expansion to retry calculation.

### Use JSON to edit a process

Choose one input and a new absolute output path:

```bash
tinker draft-upr-convert --file /work/upr.xlsx --datasource HiQLCD --out-file /work/process.json --json
tinker draft-export --draft-id ID --out-file /work/process.json --json
tinker process-export --process-id ID --out-file /work/process.json --json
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
tinker draft-create --file /work/process.json --validate-only --json
tinker draft-create --file /work/process.json --json
tinker draft-show --draft-id RETURNED_ID --json
```

Fix `data.issues` before creating a draft. Compare the returned exchanges and sources with the edited document.

### Direct workbook upload

Use this only when the requester supplied only a workbook and explicitly wants the Editor's native import.

For an existing UPR XLSX, run `datasources-list --json`, then
`draft-upr-check --file ABS_PATH --datasource ID --json`. It checks sheet names,
identity and the returned datasource list, not cell values, business rules,
references, server validation or finer-grained authorization. After explicit
authorization, `draft-upr-import --file ABS_PATH --datasource ID --json` writes a
new personal draft and may write related resources; it does not submit to the
workspace. Read the returned `draft_id` with `draft-show`. A failed or timed-out
import can have an unknown outcome; inspect the draft list before deciding what
to do, and do not automatically retry.

## Put a dataset into the Editor

1. `doctor`, `datasources-list`, and `product-categories-search` for the
   reference product's CPC code.
2. Write the process document: one JSON file following
   [process-document.schema.json](process-document.schema.json) beside this
   Skill (`"$schema": "https://download.hiq.earth/cli/tinker/schemas/process-document.schema.json"`).
   - A draft may be incomplete. Only `datasource`, `basic.product`,
     `basic.reference_product`, `basic.lci_method` and the exchanges are
     required; `product_category_code` only when the reference flow does not
     exist yet. Fill the other `basic` and `modeling` fields you have; what is
     still missing is listed by `draft-submit --validate-only` and filled with
     `draft-save` before submitting.
   - `lci_method` is the system model the dataset was built with; choose it
     from the modeling approach, never by default.
   - `exchanges`: one row per input or output with `data_item`, `category`,
     `value` (a number per reference-product output) and `unit`. Emissions are
     expressed by category (大气排放, 水体排放, 土壤排放).
   - `basic.reference_product` equals the `data_item` of one 产品 row.
   - An openLCA JSON-LD Process can be passed instead. The result carries the
     mapped document in `data.document` and every field it could not map in
     `data.unmapped`; save `data.document`, complete it, continue with it.
3. `draft-create --file ABS_PATH --validate-only --json`. Fix every issue and
   validate again until it passes. `data.data_items_missing` lists data items
   the write will create.
4. `draft-create --file ABS_PATH --json` creates those data items and the
   reference flow, saves the draft and compares each exchange with it in
   `data.readback.rows`. Keep `data.draft_id`. The write is idempotent:
   `data.request_id` (pass `--request-id` to choose it) returns the same draft
   when run again, with `data.replayed: true`. After a failure, rerun the same
   command; it never creates a second draft for the same request.
5. Fix rows with `matches: false` in the draft (below), then
   `draft-submit --validate-only` shows the Editor's submit problems as
   pointers into the draft. `draft-submit` writes the workspace process and
   returns `process_id`.
6. `process-trial-calculate`, then, only with authorization that names the
   process, `process-submit-review`. Review submission can notify reviewers;
   it does not approve or publish.

A task that already authorizes a write for an unchanged account and target
needs no second confirmation.

## Work on a draft

The draft box holds unfinished datasets outside the workspace. Saves are not
validated, so a draft can be completed over many saves and submitted once.

- For a confirmed person contact, use `persons-search --name NAME --json` or
  `persons-search --email EMAIL --json`, inspect all pages and use the returned selector details to distinguish
  candidates. Ask the user to resolve ambiguity. The result does not establish
  who is responsible and does not modify a draft.
  The Editor uses the person ID and name for `dataSetGeneratorId` /
  `dataSetGenerator` or `dataSetDocumentorId` / `dataSetDocumentor`, with the
  corresponding type set to `"0"`. For owners, `ownerContactId` and
  `ownerContactName` are JSON array strings with matching order.
- Only the person decides whether to create a contact, supplies the fields and
  executes the production write using their own identity. `person-create
  --validate-only` checks input; `--confirm` creates the contact. This does not
  link an account or modify a draft. The receipt has no contact ID; the person
  must inspect and confirm the read-only candidates. If the result is uncertain,
  do not retry; search first and verify the candidates.
- Download original evidence locally. Run `source-search --title TITLE --json`.
  If missing, use `source-create --title TITLE --classification CLASS --first-author REF --publication-type TYPE`.
  Upload with `source-attach --source-id ID --file ABS_PATH`; use `--confirm` for each authorized write.
  Verify `source-show --source-id ID --json` returns the intended `data.source.attachment`.
  Set `source_id` on every exchange (multiple UUIDs separated by commas); `description` alone is insufficient.
  Inspect `data.readback.rows` and `data.readback.source_infos` before using the draft.
  Resolve blocking trial messages and inspect `check_warning` even on validation or reuse.
- Search visible sources by title with `sources-search --title TITLE --json`.
  Add `--classification` to filter by a supported category; for
  `managementInformation.dataSetFormatSourceId`, use `DATA_SET_FORMATS`.
  Inspect all pages and use only the source confirmed by the user; this lookup
  does not select a candidate or modify a draft.

- On `draft_import_outcome_unknown`, run the returned `draft-upr-receipt` command
  with that request ID. It checks the original import without uploading again.
- Use `review-history --process-id ID --json` for approval status and the recorded
  first submission time. Use the workspace process ID, not the draft ID.
- Use `review-status --application-id ID --json` with the `application_id` from
  `review-history`. `submitted_by_me` tracks formal submission this round, not a
  local draft. Null means unassigned. Read the decision from `approval_status`,
  not from the completed and required responsibility counts.
- `drafts-list` and `draft-show` report `workspace_process_status` (the workspace
  process status ID) and `active_approval_status` (current PENDING or REVIEWING
  approval). A null field means the draft query did not supply that status.
  `last_submit_time` is submission to the workspace, not submission for approval.
- `draft-show` returns four sections in the Editor's own field names:
  `basicInformation`, `modelingAndValidation`, `managementInformation` and
  `uprProcessData` (cores with their `processDataList` items).
- `draft-save --patch @FILE` sends only the sections you change. Objects merge;
  arrays, including the whole `uprProcessData`, replace. Pass the
  `snapshot_version` you read; `snapshot_conflict` means someone saved since,
  so read again and reapply. When several sub-agents gather data for one
  dataset, one coordinator saves.
- Use the same section names with `process-update --process-id ID --patch @FILE`
  (one page per update) or `draft-save --draft-id ID --snapshot-version N --patch @FILE`.
  Preview with `--validate-only`. Get the writable keys via `tinker describe process-update --full`.
  IDs of the record, attribution, timestamps, version and review fields are read-only.
  Examples of separate patches:
  `{"basicInformation":{"descriptionDate":"2025 survey"}}`,
  `{"managementInformation":{"intendedApplication":"Internal assessment"}}`,
  `{"modelingAndValidation":{"dataSource":{"samplingProcedure":"Census"}}}`.
  Use `industryIds` (comma-separated), `industrySelections` (keys by system),
  `nameExtend` (JSON-encoded object), `completenessElementaryFlows` and
  `complianceDeclarations` (JSON-encoded arrays). Supply contact names with IDs.
  Changing the workspace quality method resets existing scores as on the web.
- `draft-submit` creates the workspace process on first submission and updates
  it afterwards. `draft-delete` removes the draft only; its process stays.

### Share a draft link

- `tinker drafts share DRAFT_ID --json` creates a link that expires after 72
  hours by default. The Editor accepts an integer from 1 to 720 for `--ttl-hours`.
  Give the intended recipient `data.url`; `data.expiresAt` gives the expiry in
  UTC. `data.token` is the share token used to revoke this link. The link uses
  `https://editor.hiqlcd.com` with the default API host. For a custom or UAT host,
  it uses the origin (scheme, host and port) from `HIQ_EDITOR_API_URL`.
- `tinker drafts unshare SHARE_TOKEN --json` revokes that link and returns
  `data.revoked: true`. Use the share token returned by `drafts share`, not a
  draft ID or a login credential.

Both commands use the signed-in Editor account and are CLI-only. Run
`tinker drafts --help` to see them. Sharing does not submit the draft.

### Complete a draft's flow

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
tinker draft-show --draft-id "$DRAFT_ID" --out-file "$SNAPSHOT" --json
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
tinker draft-save --draft-id "$DRAFT_ID" --snapshot-version "$VERSION" \
  --patch "@$PATCH" --validate-only --json
read -r -p 'After checking the full arrays and preview, type yes to save: ' CONFIRM
if [ "$CONFIRM" != yes ]; then exit 1; fi
tinker draft-save --draft-id "$DRAFT_ID" --snapshot-version "$VERSION" \
  --patch "@$PATCH" --json
tinker draft-show --draft-id "$DRAFT_ID" --out-file "$WORK_DIR/after.json" --json
printf 'Compare %s and %s, including version, target fields and unchanged rows.\n' "$SNAPSHOT" "$WORK_DIR/after.json"
read -r -p 'After comparing the snapshots, press Enter for submit precheck: ' _
tinker draft-submit --draft-id "$DRAFT_ID" --validate-only --json
```

The save preview only merges locally; it does not perform submit validation.
The final command validates the saved snapshot and reports remaining issues as
JSON Pointers. Compare the saved snapshot with the original and confirm both
flow fields, unchanged rows and the incremented `snapshot_version`; a workspace
`process-show` cannot substitute for draft readback. On a version conflict, read
again and rebuild the patch from the new snapshot. If the save outcome is unknown,
read the draft and compare its version and fields before retrying. Actual
`draft-submit` is a separate workspace write.

## Edit a workspace process

For quality scores use `dataQuality` (activity) and `backgroundDataQuality` in
the item patch, or inside `item_background` for a personal draft. Each is an
object mapping every indicator code in that method's group to its numeric
score. Before scoring, run `tinker draft-show --draft-id DRAFT --quality-options --json`
or `tinker process-show --process-id PROCESS --quality-options --json`.
Each group lists the current method's indicator codes and allowed values, even
for an unscored item. Choose one value per code. An empty group is unavailable.
Omit a group to preserve it, use null to clear it. Never fill missing scores
with 1. The server checks available levels and calculates totals at save time.

Prefer the draft. For a draft-status workspace process without one, run
`process-update` (one author section) or `process-item-update` (an item's value
or description) with `--validate-only` first to show the changes, then without.
For both commands, supply the author’s explicit `val` with `unitId` (no automatic conversion). Omit both to keep the quantity. Omit `background` to keep the upstream. For a new background use the exact dataset ID, version and model chosen by the author. Do not guess by name. A linked flow must match the reference flow. An empty link takes the reference flow as in the web editor. Preview shows requested coordinates only; the server checks compatibility when saving.

```sh
tinker process-item-update --process-id PROCESS --item-id ITEM --patch '{"val":1,"unitId":"UNIT_ID","background":{"background_id":"ID","data_version":"VERSION","system_model":"MODEL"}}' --json
tinker process-show --process-id PROCESS --full --json
tinker draft-save --draft-id DRAFT --snapshot-version 3 --patch '{"item_background":{"group_index":0,"item_index":1,"val":1,"unitId":"UNIT_ID","background":{"background_id":"ID","data_version":"VERSION","system_model":"MODEL"}}}' --json
tinker draft-show --draft-id DRAFT --json
```

For personal drafts use the exact snapshot version and zero-based `uprProcessData[group_index].processDataList[item_index]` from `draft-show`. Verify `val`, `unitId`, `upElementId`, `dataVersion`, `upElementSystemModel` after saving. No submission is needed.
