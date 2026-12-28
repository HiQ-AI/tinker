# Editing workflows

Work in the organization that owns the draft. Use [the command reference](commands.md) to find the IDs required by each example.

## Use JSON to edit a process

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

## Direct workbook upload

Use this only when the requester supplied only a workbook and explicitly wants the Editor's native import.

Check the signed-in organization and choose a datasource you can edit:

```bash
tinker datasources-list --json
tinker draft-upr-check --file /absolute/path/upr.xlsx --datasource <id-or-name> --json
```

The check requires a `基本信息` or `Basic Information` sheet, lists modeling and
`P-` sheets, and resolves the account and datasource. It uploads the workbook
to the Editor for submission checks without saving it or creating a draft.

Before importing, read `data.preflight.status` and `data.preflight.issues`.
If the status is `blocked`, use each issue's sheet and row or field path to
correct the workbook. You can still import an incomplete personal draft to
finish later if the workbook parses. A `ready` result is not a content review.

```bash
tinker draft-upr-import --file /absolute/path/upr.xlsx --datasource <id-or-name> --json
tinker draft-show --draft-id <returned-draft-id> --json
```

Import is a separate write: the Editor parses the workbook and saves a new draft,
and may also write related resources. It does not submit to the workspace. The
result contains the request ID, draft ID and snapshot. If the outcome is unknown,
run the returned `tinker draft-upr-receipt --request-id <id> --json`. A missing
receipt means no draft is currently visible for that request. The lookup does not
repeat the upload.

To find a data item ID, run `tinker data-items-search --keyword NAME --page-size 20 --json`.
The result's `data.items` contains every candidate on the page as `{ "id": "...", "name": "..." }`;
`id` is a string data item ID, not a flow ID or a process ID. `data.total` is the
upstream count and `data.next_cursor` is the next page cursor or `null`. For the
next page, run `tinker data-items-search --keyword NAME --page-size 20 --cursor 2 --json`
using the returned cursor. An empty page has `items: []`; same-name candidates
remain separate for manual identification. `--all` reads all pages. The search
uses the current account and the Editor selector's filtering and reports upstream errors.

To find a person contact, run `tinker persons-search --name NAME --json` or
`tinker persons-search --email EMAIL --json`. With both flags, both conditions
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
tinker person-create --name NAME --company-name COMPANY --validate-only --json
tinker person-create --name NAME --company-name COMPANY --confirm --json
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
tinker source-search --title Report --json
tinker source-create --title Report --classification REFERENCE_CITATION --first-author Publisher --publication-type MONOGRAPH --confirm --json
tinker source-attach --source-id ID --file /absolute/path/report.pdf --confirm --json
tinker source-show --source-id ID --json
```

Set `source_id` on every exchange (comma-separated for multiple UUIDs).
`description` alone is not a citation. Check `data.readback.all_match`:
`rows` compares each saved `sourceId`, and `source_infos` compares the
unique references with the process `sourceInfos`.

Search all visible sources by title, or filter by a classification:

```sh
tinker sources-search --title "report" --json
tinker sources-search --title "ILCD" --classification DATA_SET_FORMATS --json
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

Use `tinker review-history --process-id <workspace-process-id> --json` to read
`approval_status` and `approval_submitted_at` from visible applications. The time
is the application record’s first submission in Beijing time, not workspace
submission or a later resubmission.

With your own Editor login, use `tinker review-status --application-id <application_id> --json`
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
