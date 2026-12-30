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

The original editor can also use `process-item-update` on an approved workspace
process. Preview and same-value saves preserve approval and trial results. A
same-value save returns `written: false` with `readback`. An actual change
returns the process to editing and clears trial results without resubmitting.

```sh
tinker process-item-update --process-id PROCESS --item-id ITEM --patch '{"val":1,"unitId":"UNIT_ID","background":{"background_id":"ID","data_version":"VERSION","system_model":"MODEL"}}' --json
tinker process-show --process-id PROCESS --full --json
tinker draft-save --draft-id DRAFT --snapshot-version 3 --patch '{"item_background":{"group_index":0,"item_index":1,"val":1,"unitId":"UNIT_ID","background":{"background_id":"ID","data_version":"VERSION","system_model":"MODEL"}}}' --json
tinker draft-show --draft-id DRAFT --json
```

For personal drafts use the exact snapshot version and zero-based `uprProcessData[group_index].processDataList[item_index]` from `draft-show`. Verify `val`, `unitId`, `upElementId`, `dataVersion`, `upElementSystemModel` after saving. No submission is needed.
