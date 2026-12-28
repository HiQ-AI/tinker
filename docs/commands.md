# Command reference

`list --json` and `describe <name> --json` return the running version’s catalog and schemas. Use `whoami --json` to check the active tenant before a write.

```bash
tinker doctor
tinker doctor --offline --json
tinker list --json
tinker describe draft-create --json

tinker datasources-list --fields id,name --json
tinker processes-list --datasource HiQLCD --where '{"calculated":false}' --all --json
tinker process-show --process-ids <id1>,<id2> --json
tinker flow-properties-list --flow-id "$FLOW_ID" --json
tinker flows-search --keyword 电力 --flow-type PRODUCT_FLOW --cursor 2 --json
tinker data-items-search --keyword 电力 --page-size 20 --json
tinker product-categories-search --keyword 4912 --json

tinker draft-create --file /absolute/path/process.json --validate-only --json
tinker draft-create --file /absolute/path/process.json --json
cat process.json | tinker draft-create --stdin --json

tinker draft-show --draft-id <id> --out-file /absolute/path/draft.json --json
tinker draft-save --draft-id <id> --snapshot-version 3 --set 'basicInformation.descriptionGeneral=Updated text' --json
tinker draft-submit --draft-id <id> --validate-only --json
tinker draft-submit --draft-id <id> --json
tinker process-trial-calculate --process-id <id> --json
tinker process-submit-review --process-id <id> --json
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
| `draft-upr-check` | Check sheets, account and datasource, then upload the XLSX for Editor submission checks without saving it. |
| `draft-upr-import` | Upload an XLSX as a new personal draft using `/processDraft/import`. |
| `draft-upr-receipt` | Check the current account’s workbook import by request ID without a new upload. |
| `review-history` | Read visible approval statuses and submission times by workspace process ID. |
| `review-status` | Read your submission status and responsibility counts by application ID. |
| `draft-create` | `POST /processDraft/create`: the Editor resolves every name and returns all problems at once; missing data items and the reference flow are created, the draft is saved idempotently by `request_id` and read back row by row. |
| `draft-save` | Save a patch or scalar `--set` assignments; return saved field changes and submit preflight. |
| `draft-submit` | `POST /processDraft/validate/{id}` for the Editor's submit problems, then `SUBMIT`, which creates or updates the workspace process. |
| `draft-delete` | Delete one draft and confirm it is gone. |
| `process-update` | Patch five descriptive fields of a draft-status process under the server lock and read back. |
| `process-item-update` | Patch an item's value, description, scores, background or calculation exclusion under the server lock and read back. |
| `process-trial-calculate` | Check even for validation and reuse. Blocking messages stop calculation; warnings appear in `check_warning`. |
| `market-options` | List enabled plans, or locations with `--plan-id ID`. |
| `market-expand` | Preview a plan for selected locations and source system model; `--confirm` saves and calculates successful targets. |
| `process-submit-review` | Submit a calculated process for review and confirm its state. |

Preview excluding a non-product item with `tinker process-item-update --process-id "$PROCESS_ID" --item-id "$ITEM_ID" --patch '{"calcExcluded":true,"calcExcludedReason":"Outside the system boundary"}' --validate-only --json`. Remove `--validate-only` to save. On an excluded item, patch just `calcExcludedReason` to revise the reason. Use `--patch '{"calcExcluded":false}'` to include it again and clear the reason.

To check a draft's location, replace `123` with the `location_id` from `draft-show`, keeping the quotes:

```sh
tinker dictionary-search --menu location --all --where '{"id":"123"}' --json
```

`lon` (longitude) and `lat` (latitude) are shared directory values, not coordinates stored on a draft
or workspace process. Zero is a value; `null` means no value was returned. A region is not a site
even when coordinates are present. This lookup changes nothing.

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
