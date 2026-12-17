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
