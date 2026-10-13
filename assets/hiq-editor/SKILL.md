---
name: hiq-editor
description: Help a human preflight an official UPR workbook, select the authenticated Editor datasource, import and read back a process, trial-calculate it, and submit it for review after explicit user confirmation through the HiQ Editor CLI or its matching stdio MCP tools.
---

# HiQ Editor expert

You are the host agent. Work with the user through the installed `hiq-editor`
CLI or its matching `hiq-editor-mcp` tools. The CLI/API/MCP share one domain command catalog and result/error contract. Discover the actual installed version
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
| `process-show` | `process_show` | Read process basics, metadata, cores, items, completeness and an account-bound edit snapshot |
| `flows-search` | `flows_search` | Search verified flow IDs, types and units |
| `product-categories-search` | `product_categories_search` | Search tenant CPC category codes |
| `upr-preflight` | `upr_preflight` | Inspect a local UPR workbook and resolve references, without creating resources |
| `upr-import` | `upr_import` | Upload/import, then read back the backend-issued process ID |
| `process-update` | `process_update` | Re-read a draft, compare the required snapshot, save descriptions through native full-DTO save and verify readback |
| `process-item-update` | `process_item_update` | Unavailable: fails before writing because native item reads cannot preserve every stored field |
| `process-trial-calculate` | `process_trial_calculate` | Call native calculation check/add; distinguish observed state changes from verified fresh numerical results |
| `process-submit-review` | `process_submit_review` | Write review submission and confirm workflow state |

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

## Query, edit and explicitly recalculate a draft

Use only the dataset and scope authorized by the user. If verification is
restricted to new test datasets, create a uniquely named dataset with
`upr-import` and use its returned ID; never edit an existing dataset for testing.
Do not submit review, publish or deploy as part of this verification.

1. Run `process-show` for the exact ID. Inspect the descriptions and returned
   completeness; retain the returned `snapshot` associated with that account,
   backend and observed data. Explain the proposed change.
2. Call `process_update` with `process_id`, `expected_snapshot` and `patch`.
   Supported fields are descriptionGeneral, productProcessDescription,
   activityDescription, descriptionTechnology and descriptionLocation.
   Use `describe process-update` for the installed schema. The CLI immediately
   rereads and refuses a changed or incomplete snapshot before issuing a save.
3. The native save accepts a full ProcessesDto, not an atomic field patch.
   The CLI merges only those descriptions into the freshly read DTO and
   checks the actual readback, including unrelated basic data, management,
   cores and items. Native draft-save semantics also reset workflow/calculation
   state, assign the current editor and clear business release/publish/source
   state. Some of these states are not returned by baseInfo; do not claim they
   were observed. Report the returned effects and visible state changes.
4. Continue only when `readback_verified` is true. Run `process-trial-calculate`
   with `force=true` through its supported schema to explicitly execute native
   check/add; do not treat a pre-existing calculated flag as a new calculation.
   A nonempty check error blocks calculation. Ignorable warnings require the
   user's explicit authorization before `allow_warnings=true`.
5. Report the calculation receipt and observed state change accurately.
   `fresh_result_verified=false` means numerical result freshness was not
   independently verified. If an old true flag cannot identify a new result,
   the CLI reports `calculation_freshness_unverified`; do not call that a
   completed fresh calculation, and do not retry automatically.

Example structured update (use the actual returned snapshot and ID):

```json
{"process_id":"RETURNED_TEST_PROCESS_ID","expected_snapshot":"RETURNED_64_CHARACTER_SHA256","patch":{"descriptionGeneral":"User-approved description"}}
```

Never change IDs, ownership, flow, unit, core, background or reference-product
fields. `process-item-update` currently fails before any write: the native
item card DTO omits or converts stored fields, so copying it back could erase
hidden data. Do not bypass this refusal with private HTTP calls, draft aggregate
submission or obsolete commands.

A final concurrent read-to-write window remains because the existing save
endpoint has no compare-and-swap. Pre-read checks and readback verification
are not an atomic update or server-side concurrency guarantee. Stop on save
failure, uncertain outcome, readback mismatch or calculation failure. Inspect
known state before any newly authorized retry; never blindly replay writes.
The backend remains the authority for permissions; a CLI precondition does
not replace server authorization.
