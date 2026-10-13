# CLI-only draft description editing

This candidate does not require new Java endpoints or deployments. It uses the
existing process detail/cards reads and `/processMap/addOrUp` save, followed by
`/calculation/check` and `/calculation/add` when explicitly authorized.

`process_show` provides a SHA-256 snapshot bound to the authenticated account,
backend and observed content. `process_update` requires `expected_snapshot`,
rereads before saving and refuses a changed or incomplete snapshot. It merges
only five descriptive fields into the native full DTO, then checks requested
changes and preservation of other readable data. Native save lifecycle effects
are disclosed rather than described as an atomic partial update.

The backend has no CAS for this save: changes during the final read/write
window may still be overwritten. A successful readback does not remove that
limitation. Card DTOs are incomplete representations of stored item fields;
`process_item_update` fails before POST rather than risk erasing hidden fields.

Calculation check may legally return null. Nonempty checks block add unless
explicitly ignorable and authorized. Calling add and seeing a prior true flag
does not prove a fresh result. The candidate separates observed calculation
state transitions from independently verified numerical freshness, and rejects
unprovable completion without automatically repeating writes.

Verification must use uniquely created test datasets in isolated localhost
fixtures. Do not mutate existing datasets. Native SDK/CLI protocol tests are
not real backend/SSO/model or professional numerical acceptance. No Java
changes, deployment, publication or review submission are authorized here.
