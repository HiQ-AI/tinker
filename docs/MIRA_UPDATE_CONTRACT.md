# Mira CLI-only candidate

The current candidate is 0.12.2-dev.1. See [the native editing contract](process-editing.md) for supported fields, required snapshots, preservation checks, calculation semantics and limitations.

The previous Java atomic patch implementation was reverted. This candidate has no `/processEdit` dependency and uses the existing `/processMap/addOrUp` full-DTO contract. It detects observed changes before saving but cannot eliminate the final concurrent read-to-write window. Item edits are refused because existing cards omit persisted metadata.

No backend deployment, package release or existing dataset write is authorized in this validation phase. Tests create unique datasets in isolated localhost fixtures. Local protocol and SDK results do not prove production authorization or numerical calculation freshness.
