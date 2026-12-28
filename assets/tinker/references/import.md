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
identity, datasource and the Editor's submit rules without saving the workbook.
Inspect `preflight.status` and `preflight.issues` for locations and fixes. This
does not check finer-grained authorization. After explicit
authorization, `draft-upr-import --file ABS_PATH --datasource ID --json` writes a
new personal draft and may write related resources; it does not submit to the
workspace. Read the returned `draft_id` with `draft-show`. A failed or timed-out
import can have an unknown outcome; inspect the draft list before deciding what
to do, and do not automatically retry.

## Put a dataset into the Editor

1. `doctor`, `datasources-list`, and `product-categories-search` for the
   reference product's CPC code.
2. Write the process document: one JSON file following
   [process-document.schema.json](../process-document.schema.json) beside this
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
