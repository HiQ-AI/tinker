---
name: hiq-editor
description: Put an LCA dataset into the HiQ Editor through the hiq-editor CLI or its stdio MCP tools - write a JSON process document (or bring an openLCA JSON-LD Process), validate it, create a draft-box draft, fix and submit it to the workspace, trial-calculate it and, with explicit authorization, submit it for review.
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
| `drafts-list` | `drafts_list` | Read the current account's draft-box drafts |
| `draft-show` | `draft_show` | Read one draft's metadata and complete snapshot |
| `draft-create` | `draft_create` | Validate a process document and create a new draft from it |
| `draft-save` | `draft_save` | Merge a partial patch into the draft and save it without validation |
| `draft-submit` | `draft_submit` | Validate the draft and write it to the workspace; returns `process_id` |
| `draft-delete` | `draft_delete` | Delete one of the current account's drafts |
| `process-update` | `process_update` | Edit existing draft descriptive fields and verify readback |
| `process-item-update` | `process_item_update` | Edit existing draft item quantity/description and verify readback |
| `process-trial-calculate` | `process_trial_calculate` | Write trial calculation results and confirm them |
| `process-submit-review` | `process_submit_review` | Write review submission and confirm workflow state |

`hiq-editor describe COMMAND --json` gives the command's `inputSchema`,
`outputSchema` and `errorSchema`; read it instead of guessing fields. Use
`--json` for every call: success is one envelope on stdout
(`{ok, command, text, data}`), failure one on stderr (`{ok:false, kind, code,
message, data}`) with exit code 2 config, 3 validation, 4 upstream, 5 transport.
Structured inputs go in a file or through `--stdin` (`draft-create --stdin`,
`call COMMAND --stdin`). Never wrap business parameters in environment
variables to bypass schema validation.

## Put a dataset into the Editor

1. Establish the account (`doctor`), the target datasource
   (`datasources-list`) and the reference product's CPC code
   (`product-categories-search`).
2. Write the process document: one JSON file that follows
   [process-document.schema.json](process-document.schema.json) beside this
   Skill (add `"$schema": "https://download.hiq.earth/cli/hiq-editor/schemas/process-document.schema.json"`
   for editor support).
   - `basic` and `modeling` carry the Editor's basic information and modeling
     and validation fields. Enumerated fields accept only the listed values.
     `lci_method` is the system model the dataset was modeled with
     (`CUT_OFF`, `APOS`, `EN_15804`, `CONSEQUENTIAL`, `CONSEQUENTIAL_LONG`);
     choose it from the modeling approach, never by default.
   - `exchanges` has one row per input or output: `data_item`, `category`,
     `value` (a number, per reference-product output, without unit) and `unit`
     (an Editor unit name). Emissions are expressed by category (大气排放,
     水体排放, 土壤排放); there is no direction field.
   - `basic.reference_product` equals the `data_item` of one 产品 row.
   - An openLCA JSON-LD Process can be passed instead. `draft-create` maps what
     it can, returns the mapped document in `data.document`, and lists every
     source field it could not map in `data.unmapped`. Save `data.document`,
     complete it, and continue with that process document.
3. `draft-create --file ABS_PATH --validate-only --json`. It writes nothing and
   returns every problem at once in `data.issues`: a JSON Pointer to the field,
   the message and, for enumerated fields, `allowed`. It also checks the
   datasource, unknown units, duplicate data-item names, the reference flow and
   CPC code against the Editor. Fix all listed problems and validate again
   until it passes. `data.data_items_missing` lists data items that will be
   created.
4. `draft-create --file ABS_PATH --json` creates missing data items and the
   reference flow, saves a new draft and reads it back. Keep `data.draft_id`.
   `data.readback.rows` compares each exchange with the draft; every row with
   `matches: false` names its `differences`. Fix those in the draft (step 5)
   before submitting.
   If the command fails after validation, `data` keeps what was already
   written (`data_items_created`, `reference_flow_id`) and `draft_id` is null.
   Run `drafts-list --keyword PRODUCT --json`: no new draft means nothing was
   saved — fix the cause from the message and run `draft-create` again; the
   created data items and reference flow are reused. Never create the same
   dataset twice without that check.
5. Fill or correct the draft with `draft-show` and `draft-save` (below).
6. `draft-submit` writes the workspace process and returns `process_id`. Then
   `process-show`, `process-trial-calculate` and, only with explicit
   authorization naming the process, `process-submit-review`.

If the current task already explicitly authorizes the write or calculation
and its account/organization/target have not changed, continue without
asking again. Review submission requires authorization that explicitly
includes submitting that process for review; a general request to prepare a
dataset does not imply it. Review submission can send notifications. It does
not approve or publish the dataset.

When a write's response or readback is incomplete, state exactly what is known
and what remains uncertain. Do not retry writes blindly, guess IDs from names,
timestamps or list differences, or treat a malformed response as no data.

This is the standalone HiQ Editor expert. It does not impersonate the cloud
`dataset-build` expert, share that expert's identity/entitlement or implement
autonomous raw-material-to-model authoring. Skill instructions guide the host;
they do not replace execution permissions, backend ACLs or trusted receipts.

## Work on a draft

The draft box holds unfinished datasets outside the workspace. A save is not
validated, so a draft can be completed over many saves and submitted once.

1. Read it with `draft-show`. Pass `out_file` (absolute path) to get
   `{draft_id, snapshot_version, data}` as a file instead of a large result.
   `data` has four sections in the Editor's own field names:
   `basicInformation`, `modelingAndValidation`, `managementInformation` and
   `uprProcessData` (cores, each with its `processDataList` items). Read field
   names from the snapshot; do not invent new ones.
2. Save changes with `draft-save`. `patch` contains only the sections you
   change; object fields merge into the stored snapshot, while arrays,
   including the whole `uprProcessData`, replace it. To change an item, edit
   `uprProcessData` from the latest snapshot and send it back complete
   (`hiq-editor call draft_save --stdin --json`).
3. Each save raises `snapshot_version` by one. Pass the version you read as
   `snapshot_version`; `snapshot_conflict` means someone saved after your read,
   so read again and reapply. When several sub-agents gather data for one
   dataset, they return findings and one coordinator saves the draft.
4. `drafts-list` shows `items_without_data_item` per draft: items whose data
   item is not linked and must be fixed before submission.
5. `draft-submit` checks the editor form's required fields and either creates
   a workspace process (first submission) or updates the one already
   associated with the draft. A validation error lists missing fields; save
   them and submit again. The draft stays; later submissions update the same
   process.
6. `draft-delete` removes only the draft; an associated workspace process is
   kept.

The commands act on the signed-in account's own drafts. If a save or submit
reports an unknown outcome, read the draft with `draft-show` and compare
`snapshot_version`, `last_operation` and `process_id` before repeating it.

## Edit an unsubmitted workspace process

Prefer the draft for changes. For a workspace process without a draft, read
`process-show` first and show the intended changes. Use `process-update`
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
