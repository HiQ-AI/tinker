# Tinker

Create, validate and submit life cycle assessment (LCA) datasets in HiQ Editor from your terminal.

[简体中文](README.zh-CN.md)

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![CI](https://github.com/HiQ-AI/tinker/actions/workflows/ci.yml/badge.svg)](https://github.com/HiQ-AI/tinker/actions/workflows/ci.yml)

## When to Use

- **Batch authoring in HiQ Editor from terminal or CI.** Import Excel/JSON LCA inventories into drafts, edit exchanges and upstream links, validate, and submit for review without manual clicking.
- **Delegating dataset edits to AI agents.** Grant scoped delegated access with `tinker login --agent` and drive edits through the CLI or `tinker-mcp` under your organization's permissions.

**Tinker vs Environmental Data:** use [Environmental Data](https://github.com/HiQ-AI/environmental-data) for read-only background database and EPD search; use Tinker when creating, editing, validating, and submitting your own drafts in HiQ Editor.

## Highlights

- Import a workbook or JSON process into a draft.
- Edit exchanges and upstream links, then validate the draft before review.
- Use the [CLI](docs/commands.md), [stdio MCP](docs/mcp.md) or [TypeScript API](docs/api.md).

## Quick Start

Only the client is open source. You need a HiQ Editor account. Install the client, confirm the device code in your browser and select the organization that owns your drafts:

```sh
curl -fsSL https://download.hiq.earth/cli/tinker/install.sh | sh
tinker login
tinker whoami --json
tinker datasources-list --json
```

See [Windows installation and upgrades](INSTALL.md) or follow the [editing guide](docs/editing.md) to create your first draft.

## Use with AI Agents

For delegated access, run `tinker login --agent` and confirm offline access. Configure your MCP host to launch the executable returned by `command -v tinker-mcp` under the same OS account. Ask it to call `datasources_list` with `{}`. See [MCP setup](docs/mcp.md) and the [process format](docs/contract.md).

## HiQ Tool Suite

Standalone tools linked by the [Command Contract v1](https://github.com/HiQ-AI/cortex-cli/blob/main/command-contract-v1.md). Each tool can be installed and used independently.

| Tool | Role | Account |
| --- | --- | --- |
| [Fixer](https://github.com/HiQ-AI/fixer) | Shared task ledger and handoffs for people and AI agents | Self-hosted |
| [Merc](https://github.com/HiQ-AI/merc) | Local multi-worker CLI session pool and message board | Local only |
| [Comms](https://github.com/HiQ-AI/comms) | Resident IM watcher daemon and CLI for AI agents | Local only (`dws`) |
| [Cortex CLI](https://github.com/HiQ-AI/cortex-cli) | Manifest-driven installer, upgrader and identity doctor | Local only |
| **[Tinker](https://github.com/HiQ-AI/tinker)** | LCA dataset editor CLI and stdio MCP client | HiQ Editor account |
| [Environmental Data](https://github.com/HiQ-AI/environmental-data) | Traceable LCA background data and published EPD search CLI | HiQ account (EPDs public) |

Full overview and architecture: [github.com/HiQ-AI](https://github.com/HiQ-AI)

## Telemetry

Tinker sends a single minimal, non-blocking usage event per CLI execution (except `--help`, `-h`, `--version`, and `version`) to `https://x.hiqlcd.com/api/telemetry/v1/cli-events` (overridable with `HIQ_TELEMETRY_ENDPOINT`). No `Authorization`, `X-API-Key`, or `Cookie` header is sent, and delivery failures are dropped silently without affecting exit codes or stdout/stderr.

- **Collected (15 fields):** random `event_id`, UTC timestamp rounded to seconds, `cli` (`tinker`), `cli_version`, allowlisted `command_group`/`subcommand` (unknown commands normalized to `other`/`unknown`; `call` reports only `call`), `os`, `arch`, `exit_code`, structured `error_class`, `duration_ms`, `auth_state` enum, domain-separated 16-hex SHA-256 `tenant_hash`/`user_hash` (only when non-PII internal IDs are already resolved locally; otherwise `null`), and `host_agent` enum (from explicit environment flags or `install --agent`, never process scanning).
- **Never collected:** search/filter text, `--args` JSON, file paths or contents, draft/process/dataset IDs, credentials, tokens, API keys, emails, names, hostnames, IPs, raw `argv`, or error message text.
- **Opt out:** set `HIQ_NO_TELEMETRY=1` (`true`/`yes`/`on`), `DO_NOT_TRACK=1` (`true`), or `HIQ_TELEMETRY_ENDPOINT=""` to disable completely (zero events, zero hashes, zero network requests, zero output).
- **Retention:** raw events are retained for 90 days and aggregated metrics for 24 months (edge access logs ≤ 7 days, unlinked from event payloads).

## Security & License

Device credentials are stored in `~/.config/tinker/credentials.json` (0600). `tinker logout` revokes the device and removes the file. For environment-based authentication, prefer `TINKER_API_KEY` or `TINKER_TOKEN` (mutually exclusive; never set both), and `TINKER_API_URL`, `TINKER_SSO_USER_INFO_URL`, and `TINKER_OAUTH_URL` for non-production endpoints. Matching `HIQ_EDITOR_*` variables remain supported as a 90-day compatibility fallback when the corresponding `TINKER_*` variable is unset; setting a credential variable to an empty/blank value refuses fallback to both legacy variables and stored login.

The client is licensed under [Apache-2.0](LICENSE). HiQ Editor's backend and data services are proprietary. See [notices](NOTICE).
