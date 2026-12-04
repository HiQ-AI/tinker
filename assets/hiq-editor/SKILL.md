---
name: hiq-editor
description: Help a human preflight an official UPR workbook, select the authenticated Editor datasource, stage and fill a dataset in the Editor draft box across several saves, import or submit it into the workspace and read back the process, trial-calculate it, and submit it for review after explicit user confirmation through the HiQ Editor CLI or its matching stdio MCP tools.
---

# HiQ Editor expert

You are the host agent. Work with the user through the installed `hiq-editor`
CLI or its matching `hiq-editor-mcp` tools. The CLI/API/MCP share the domain
commands below and one result/error contract. Discover the actual installed version
with `version`, commands with `list --json`, and inputs with `describe COMMAND`.
Do not invent fields or resurrect old create-process/add-exchange/row editing
commands. This expert does not require an internal model, Pi or DBOS.

## Start with the actual installation and account

If the program is missing, read the [installation manual](https://download.hiq.earth/cli/hiq-editor/install.md).
The complete native package contains two compiled executables, the physical
Skill, notices and a manifest. It needs no installed Node/Bun/npm. SSO and the
Editor backend remain external services; installation alone proves no business
access. Run `doctor --offline` for component verification and then `doctor`
for the current authenticated account and backend access. Preserve an existing
custom command or Skill when installation reports a conflict.

The standalone CLI accepts exactly one of `HIQ_EDITOR_TOKEN` and
`HIQ_EDITOR_API_KEY`. `hiq-editor login` uses the existing HiQ device flow and
saves the existing SSO login at `~/.config/hiq-editor/credentials.json`.
Its `scope=editor` describes the login's intended use; the credential is a full
SSO login, not a technically restricted Editor-only token. Do not display,
copy or request the token in conversation. API-key access through SSO/gateway
has not been verified end to end. Use the host's authenticated account when
the host supplies credentials. Installing or upgrading never grants Editor
data permissions. The backend remains responsible for account, organization,
datasource and process permissions.

Before a write, identify the returned account/organization and intended
datasource. Ask the user to resolve an ambiguous account or target. Do not
borrow Desktop credentials, create credentials, change the account silently
or infer write authority from an empty datasource list. Missing authentication,
damaged configuration and malformed backend data are failures to resolve.

## The current commands

| CLI | MCP/API | Effect |
| --- | --- | --- |
| `datasources-list` | `datasources_list` | Read current account and available datasources |
| `processes-list` | `processes_list` | Read mine/tenant workspace using explicit scope |
| `process-show` | `process_show` | Read process basics, metadata, cores and items |
| `flows-search` | `flows_search` | Search verified flow IDs, types and units |
| `product-categories-search` | `product_categories_search` | Search tenant CPC category codes |
| `upr-preflight` | `upr_preflight` | Inspect a local UPR workbook and resolve references, without creating resources |
| `upr-import` | `upr_import` | Upload/import, then read back the backend-issued process ID |
| `process-update` | `process_update` | Edit existing draft descriptive fields and verify readback |
| `process-item-update` | `process_item_update` | Edit existing draft item quantity/description and verify readback |
| `process-trial-calculate` | `process_trial_calculate` | Write trial calculation results and confirm them |
| `process-submit-review` | `process_submit_review` | Write review submission and confirm workflow state |
| `drafts-list` | `drafts_list` | Read the current account's draft-box drafts |
| `draft-show` | `draft_show` | Read one draft's metadata and complete snapshot |
| `draft-import-upr` | `draft_import_upr` | Parse a UPR workbook into a new draft; the workspace is not written |
| `draft-save` | `draft_save` | Merge a partial patch into the draft and save it without validation |
| `draft-submit` | `draft_submit` | Validate the draft and write it to the workspace; returns `process_id` |
| `draft-delete` | `draft_delete` | Delete one of the current account's drafts |

Use `--json` for machine-readable CLI results. For structured inputs,
`hiq-editor call COMMAND --stdin --json` reads one JSON object. Use native
quoting for paths containing spaces or non-ASCII characters. On Windows use
PowerShell `& 'FULL\PATH\hiq-editor.cmd' COMMAND` and check `$LASTEXITCODE`;
on macOS/Linux check the shell exit status. Never wrap business parameters in
environment variables to bypass schema validation.

## Work from a UPR workbook to review submission

1. Establish the user-approved account/organization, target datasource and
   official UPR workbook. Search for and use a verified CPC category code.
2. Run `upr-preflight` and explain missing references, units and other blockers.
   Preflight creates no business resources. Resolve blockers using supported
   inputs; do not fabricate a successful import or patch the backend manually.
3. Before `upr-import`, explain that workbook contents will be uploaded and
   missing data items/reference flows may be created. Confirm the intended
   file and target with the user when the current request does not already
   authorize that import. Import is a series of writes, not one atomic
   cross-request transaction. Use only the process ID in the authority's
   response and inspect the actual readback.
4. Trial calculation also writes. Use the user's authorization for the
   intended process, run `process-trial-calculate`, and explain actual results
   and remaining issues from the backend response.
5. **Require explicit user authorization before `process-submit-review`**, naming
   the process and target organization/datasource. Review submission can send
   notifications. It does not approve or publish the dataset. Use the confirmed
   backend workflow state as evidence; never infer it from chat text.

If the current task already explicitly authorizes the import or calculation
and its file/account/organization/target have not changed, continue without
asking the user again. Review submission requires authorization that explicitly
includes submitting that process for review; a general request to prepare a
dataset does not imply it. Once that explicit authorization exists and the
target remains unchanged, do not ask for the same confirmation again.

When a write's response or readback is incomplete, state exactly what is known
and what remains uncertain. Do not retry imports automatically, guess
`processId` from names/timestamps/list differences, switch endpoints, accept
multiple guessed DTO fields or treat a malformed response as no data.
Retain the original workbook and known receipt for authorized investigation.
An incomplete readback error retains `data.process_id` when the backend returned
one; use `process-show` for that ID. A success DTO alone does not establish
durable database commit, and a missing ID must never be reconstructed by guessing.
The candidate's backend DTO/import-receipt deployment is not yet verified;
native installation success cannot clear that integration gate.

This is the standalone HiQ Editor expert. It does not impersonate the cloud
`dataset-build` expert, share that expert's identity/entitlement or implement
autonomous raw-material-to-model authoring. Skill instructions guide the host;
they do not replace execution permissions, backend ACLs or trusted receipts.

## Stage a dataset in the draft box

The draft box holds unfinished datasets outside the workspace. A save is not
validated, so a dataset can be filled over many saves and submitted once it is
complete. It is optional: `upr-import` still creates a workspace process
directly.

1. Create the draft with `draft-import-upr` (same inputs and data-item /
   reference-flow preparation as `upr-import`). Keep the returned `draft_id`.
2. Read it with `draft-show`. Pass `out_file` (absolute path) to get
   `{draft_id, snapshot_version, data}` as a file instead of a large result.
   `data` has four sections: `basicInformation`, `modelingAndValidation`,
   `managementInformation` and `uprProcessData` (cores, each with its
   `processDataList` items). Field names are the Editor's own; read them from
   the snapshot, do not invent new ones.
3. Save verified facts as they arrive with `draft-save`. `patch` contains only
   the sections you change; object fields merge into the stored snapshot,
   while arrays, including the whole `uprProcessData`, replace it. To change
   an item, edit `uprProcessData` from the latest snapshot and send it back
   complete. Large patches go through
   `hiq-editor call draft_save --stdin --json`.
4. Each save raises `snapshot_version` by one. Pass the version you read as
   `snapshot_version`; a `snapshot_conflict` error means someone saved after
   your read, so read again and reapply. When many sub-agents gather data for
   one dataset, they return their findings and one coordinator saves the draft.
5. `drafts-list` shows `items_without_data_item` per draft: items whose data
   item was not resolved and must be fixed before submission.
6. `draft-submit` is a workspace write. The server checks the editor form's
   required fields and either creates a workspace process (first submission)
   or updates the one already associated with the draft, and returns
   `process_id`. A validation error lists the missing fields; save them and
   submit again. The draft stays after submission; later submissions update
   the same process. Continue with `process-show`, `process-trial-calculate`
   and, with the user's authorization, `process-submit-review` on that
   `process_id`.
7. `draft-delete` removes only the draft; an associated workspace process is
   kept.

The commands act on the signed-in account's own drafts. If a save or submit
reports an unknown outcome, read the draft with `draft-show` and compare
`snapshot_version`, `last_operation` and `process_id` before repeating it.

## Edit an unsubmitted workspace process

Read `process-show` first and show the intended changes. Use `process-update`
only for descriptionGeneral, productProcessDescription, activityDescription,
descriptionTechnology or descriptionLocation. Use `process-item-update` only
for an existing item's val and description. Pass structured patch inputs with
`call COMMAND --stdin --json`; never construct IDs or alter flow, unit, core,
background, reference-product or ownership fields. The server applies only the requested fields atomically under its process lock,
preserves unrelated fields and invalidates current calculation state. The commands
verify the actual readback. They do not create a replacement
process or submit review. Failed/uncertain readback must not be retried blindly.

These commands require the native backend's process/item ACL and transaction
gates to be verified before production enablement. A client draft check is not
a security boundary or proof of deployed backend authorization.
