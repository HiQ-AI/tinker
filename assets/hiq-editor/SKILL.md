---
name: hiq-editor
description: Put an LCA dataset into the HiQ Editor through the hiq-editor CLI or its stdio MCP tools - write a JSON process document (or bring an openLCA JSON-LD Process), validate it, create a draft-box draft, fix and submit it to the workspace, trial-calculate it and, with explicit authorization, submit it for review.
---

# HiQ Editor expert

Work through the installed `hiq-editor` CLI or the matching `hiq-editor-mcp`
tools; both run the same commands with the same inputs and results.

## Installation and account

If the program is missing, read the [installation manual](https://download.hiq.earth/cli/hiq-editor/install.md).
`hiq-editor doctor --offline` verifies the installed package; `hiq-editor doctor --json`
shows the signed-in account and whether the Editor answers.

The CLI takes exactly one of `HIQ_EDITOR_TOKEN` and `HIQ_EDITOR_API_KEY`, or the
login saved by `hiq-editor login` (the HiQ device flow). Never show, copy or ask
for the token in conversation. Installing grants no Editor data permission; the
Editor decides account, datasource and process access.

Before a write, know the account and the target datasource. Ask the user when
either is ambiguous.

## How every command works

- `hiq-editor list --json` lists the commands. `hiq-editor describe COMMAND --json`
  gives its `inputSchema`, `outputSchema`, `errorSchema` and a minimal `example`.
  Read it instead of guessing fields.
- Pass `--json` on every call. Success is one envelope on stdout,
  `{ok, command, text, data}`; failure is one on stderr, `{ok:false, kind, code, message, data}`,
  with exit code 2 config, 3 validation, 4 upstream, 5 transport.
- Scalars are flags (`--draft-id`, `--page-size`). Objects are JSON in the flag,
  `@/absolute/path.json`, or `--stdin` for the command's document or patch.
  `hiq-editor call COMMAND --stdin` takes the whole input as one JSON object.
- A failure lists every input problem in `data.issues`: a JSON Pointer, a
  `code`, the message and, where the Editor knows them, `allowed` values or
  name candidates. `data.next` names the command to run next: how to fix the
  input, or the read-only command that shows what a write actually did.
- Datasources, locations, units, data items, categories and dictionary values
  are given by name; a name the Editor does not know comes back with candidates.

## Families

**Lists** — `datasources-list`, `processes-list`, `flows-search`,
`product-categories-search`, `sources-search`, `drafts-list`. Each returns `data.items`,
`data.total` and `data.next_cursor`. Pass `--cursor` for the next page or
`--all` for every page. `--fields id,name` keeps only those fields;
`--where '{"calculated":false}'` keeps items whose fields equal those values.

**Reads** — `process-show`, `draft-show`. `draft-show --out-file ABS_PATH`
writes `{draft_id, snapshot_version, data}` to a file instead of returning it.

**Writes** — `draft-create`, `draft-save`, `draft-submit`, `draft-delete`,
`process-update`, `process-item-update`, `process-trial-calculate`,
`process-submit-review`. Every write takes `--validate-only`: it runs all
checks, reports what would change and writes nothing (`data.written: false`).
A real write returns `data.written: true` and reads its result back. When a
write's outcome is unknown, run the command in `data.next` before repeating it.

## Put a dataset into the Editor

1. `doctor`, `datasources-list`, and `product-categories-search` for the
   reference product's CPC code.
2. Write the process document: one JSON file following
   [process-document.schema.json](process-document.schema.json) beside this
   Skill (`"$schema": "https://download.hiq.earth/cli/hiq-editor/schemas/process-document.schema.json"`).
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

- For `managementInformation.dataSetFormatSourceId`, search with
  `sources-search --title TITLE --classification DATA_SET_FORMATS --json`.
  Inspect all pages and use only the source confirmed by the user; this lookup
  does not select a candidate or modify a draft.

- `draft-show` returns four sections in the Editor's own field names:
  `basicInformation`, `modelingAndValidation`, `managementInformation` and
  `uprProcessData` (cores with their `processDataList` items).
- `draft-save --patch @FILE` sends only the sections you change. Objects merge;
  arrays, including the whole `uprProcessData`, replace. Pass the
  `snapshot_version` you read; `snapshot_conflict` means someone saved since,
  so read again and reapply. When several sub-agents gather data for one
  dataset, one coordinator saves.
- `draft-submit` creates the workspace process on first submission and updates
  it afterwards. `draft-delete` removes the draft only; its process stays.

## Edit a workspace process

Prefer the draft. For a draft-status workspace process without one, run
`process-update` (descriptive fields) or `process-item-update` (an item's value
or description) with `--validate-only` first to show the changes, then without.
Flow, unit, core, background and ownership are not editable here.
