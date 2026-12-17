# MCP over stdio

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

## Identity and tools

`src/server.ts` loads configuration at startup. For each call `src/commands.ts` reads the current credentials and selects the matching transport. With no host credentials set, MCP and the CLI use the same rotating `~/.config/tinker/credentials.json`. Sign in before launching MCP. For host-managed credentials, provide exactly one of `HIQ_EDITOR_API_KEY` or `HIQ_EDITOR_TOKEN` through the host’s environment. Clear both to return to device login. See [endpoints](../README.md#host-credentials-and-endpoints).

The adapter publishes the domain catalog except `person_create`, `source_create`, and `source_attach`. CLI setup, login, share links and local file operations are not standalone MCP tools. Read the tool’s input schema before writing. After changing organizations use `tinker whoami --json` and verify `datasources_list` again.

## Installation and migration

Native installation includes `tinker-mcp`. `hiq-editor-mcp` remains an alias. On Windows use the `.cmd` launcher through `cmd.exe` with `/c` and its full path. A host that does not inherit your shell’s PATH needs an absolute path. [Installation guide](../INSTALL.md).

[Claude Desktop configuration](https://modelcontextprotocol.io/docs/develop/connect-local-servers) · [Claude Code](https://code.claude.com/docs/en/mcp) · [Codex](https://developers.openai.com/codex/mcp/)
