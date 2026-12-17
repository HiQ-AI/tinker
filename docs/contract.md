# Process documents and command results

## Process document

`draft-create` takes one JSON document: `datasource`, `product_category_code`,
`basic` (the Editor's basic information), `modeling` (modeling and validation)
and `exchanges` (one row per input or output: `data_item`, `category`, `value`,
`unit`, optional uncertainty, description, quality and background references).
The schema ships as [process-document.schema.json](../assets/tinker/process-document.schema.json) beside the
Skill and is published at
`https://download.hiq.earth/cli/tinker/schemas/process-document.schema.json`.
The Editor resolves locations, units, data items and dictionary values by name
with the same parser as its web import.

An openLCA JSON-LD Process (`"@type": "Process"`, olca-schema 2) is also
accepted. Name, description, location, validity dates, technology/geography
descriptions, intended application, use advice, completeness description,
`LCI_RESULT` type, Editor-label tags and the exchanges (flow name, amount, unit,
description; category from direction, flow type and the elementary-flow
compartment) are mapped. Every field without an Editor counterpart, and every
exchange whose category cannot be decided, is listed in `data.unmapped`; the
mapped document is returned in `data.document`.

## Machine contract

Global `--json` writes one envelope to stdout:

```json
{"ok":true,"command":"process_show","text":"...","data":{"process":{"id":"..."}}}
```

Errors are written to stderr:

```json
{"ok":false,"kind":"validation","code":"document_invalid","message":"...","data":{"issues":[{"pointer":"/exchanges/1/unit","code":"unit_not_found","message":"...","allowed":["kWh"]}],"next":["tinker describe draft-create --json"]}}
```

`list --schema --json` returns the full domain command catalog.
`describe COMMAND --schema --json` includes its `errorSchema`.

Exit codes: `0` success, `2` configuration/authentication, `3` validation,
`4` upstream contract failure, `5` transport failure, `1` unknown failure.

### Working with several records

- `processes-list --keywords glass,steel` combines matches by process ID. Keywords
  match the process name or reference product. The default row is `id`, `name`,
  `status`, `location`; add `--fields` for more fields such as `reference_product`.
- `process-show --process-ids ID1,ID2` and `draft-show --draft-ids ID1,ID2` return
  `data.results` in input order, including per-ID errors. The process exchange table
  shows upstream names already present on the workspace exchange. It does not
  load licensed background details.
- `draft-show --draft-id ID --fields basicInformation.descriptionGeneral` returns
  the selected values keyed by path, with absent paths in `missing_fields`.
- Repeat `draft-save --set section.field=value` for scalar changes. Use `--patch`
  for objects or arrays. Saving returns `changes` from the confirmed snapshot and
  `preflight`; an unavailable preflight leaves the confirmed save intact.
- `draft-submit --validate-only` exits 0 when validation runs, including when the
  draft is blocked. Read `data.preflight.status` and `issues`; request failures still
  exit nonzero. For example, query options with `dictionary-search --menu technical_level`,
  `--menu location --keyword NAME`, or `--menu industry-classification` followed by
  `--menu industry --classification-id ID`.
