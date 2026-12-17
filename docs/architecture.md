# Architecture

```text
agent / script / ctx.editor
          |
          | subprocess + JSON
          v
      tinker CLI
      - validates inputs
      - aggregates native calls
      - performs readback
      - emits one JSON result
          |
          | Editor credential + userId
          v
x.hiqlcd.com/api/dataset/*  (APISIX)
          |
          v
Editor native application API
```

The host Agent owns the conversation and decides when to invoke each operation.
`tinker` owns input validation, its native API sequence and authoritative
readback. CLI and API share a catalog and implementation; MCP exposes the same
implementation for its subset of that catalog.

## Development

```bash
npm install
npm test
npm run build
npm run build:bin
```

The version lives in `package.json`; `prebuild` stamps it into
`src/version.ts` for single-file binaries.
