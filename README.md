# Tinker

Create and edit life-cycle assessment datasets in HiQ Editor. Import a workbook or JSON process, validate a draft, change exchanges and upstream links, and submit a process for review. Use the CLI for interactive work, stdio MCP for an agent, or the TypeScript API for an application.

Only the Tinker client is open source. The HiQ Editor backend and data services are not included or open source. You need a HiQ Editor account to use those services.

## Install

```sh
curl -fsSL https://download.hiq.earth/cli/tinker/install.sh | sh
```

[Windows, manual installation and upgrades](INSTALL.md). The native bundle includes both commands. `hiq-editor` and `hiq-editor-mcp` remain available for older configurations.

## Sign in

```sh
tinker login
tinker whoami --json
```

Confirm the device code in your browser. Choose the organization that owns your drafts. Use `tinker login --agent` for an assistant and confirm offline access. `tinker logout` revokes the device and removes the local file.

Credentials rotate in `~/.config/tinker/credentials.json` (0600). Sign in again after an old SSO login. Existing personal API keys still work.

## Configuration

The CLI and MCP share these settings. The TypeScript API accepts credentials directly.

`HIQ_EDITOR_API_KEY` supplies a personal API key. `HIQ_EDITOR_TOKEN` supplies a host-issued SSO session or Cortex task delegation. Set just one, or unset both to use device login. Blank or conflicting settings cause a configuration error.

| Variable | Default |
|---|---|
| `HIQ_EDITOR_API_URL` | `https://x.hiqlcd.com/api/dataset` |
| `HIQ_EDITOR_OAUTH_URL` | `/oidc` on the Editor API origin, normally `https://x.hiqlcd.com/oidc` |
| `HIQ_EDITOR_SSO_USER_INFO_URL` | `https://x.hiqlcd.com/api/sso/user/info/current` |

For UAT, set all three endpoints before signing in. Device login is bound to the issuer and Editor resource. `tinker doctor --json` distinguishes configuration, identity lookup and datasource failures.

## CLI

```sh
tinker datasources-list --json
tinker describe draft-create --json
```

## MCP

Run `tinker login` in a terminal first. Use the same OS account and home directory for the MCP host. Locate `tinker-mcp` with `command -v tinker-mcp` and replace the example path below. Restart the host and ask it to call `datasources_list` with `{}`.

**Claude Desktop** · `claude_desktop_config.json`

```json
{"mcpServers":{"tinker":{"command":"/absolute/path/to/tinker-mcp"}}}
```

**Claude Code**

```sh
claude mcp add --transport stdio tinker -- "$(command -v tinker-mcp)"
```

**Codex** · `~/.codex/config.toml`

```toml
[mcp_servers.tinker]
command = "/absolute/path/to/tinker-mcp"
```

## TypeScript

With `@hiq-ai/tinker` installed and an existing personal key available to your app:

```ts
import { createEditorClient } from "@hiq-ai/tinker/api";
const client = createEditorClient({ apiKey: process.env.HIQ_EDITOR_API_KEY });
console.log((await client.datasourcesList()).data);
```

## Guides

- [Commands](docs/commands.md) · [Editing workflows](docs/editing.md)
- [Process format and machine contract](docs/contract.md)
- [MCP setup and troubleshooting](docs/mcp.md) · [TypeScript API](docs/api.md)
- [Architecture and development](docs/architecture.md)
- [Apache 2.0](LICENSE) · [Notices](NOTICE)
