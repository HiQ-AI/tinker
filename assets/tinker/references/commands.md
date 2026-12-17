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
