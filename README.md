<div align="center">

# mcpgen

### Turn any API into an MCP server an AI agent can actually use.

Point it at an **OpenAPI spec**, a **GraphQL schema**, or a **code repo** — get a
working, typed, deployable [Model Context Protocol](https://modelcontextprotocol.io)
server back. Each server is built, started and called before you get it.

[![CI](https://github.com/MobsLInep/mcpgen/actions/workflows/ci.yml/badge.svg)](https://github.com/MobsLInep/mcpgen/actions/workflows/ci.yml)
[![CodeQL](https://github.com/MobsLInep/mcpgen/actions/workflows/codeql.yml/badge.svg)](https://github.com/MobsLInep/mcpgen/actions/workflows/codeql.yml)
[![npm](https://img.shields.io/npm/v/mcpgenx.svg?logo=npm&color=cb3837)](https://www.npmjs.com/package/mcpgenx)
[![docs](https://img.shields.io/badge/docs-mcpgen--cli.vercel.app-0ea5e9)](https://mcpgen-cli.vercel.app)
[![node](https://img.shields.io/badge/node-%E2%89%A520-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![stars](https://img.shields.io/github/stars/MobsLInep/mcpgen?style=social)](https://github.com/MobsLInep/mcpgen/stargazers)

```bash
npx mcpgenx generate ./openapi.yaml --out ./my-server
```

<img src="./docs/assets/demo.svg" alt="mcpgen generating and verifying an MCP server from an OpenAPI spec" width="720" />

</div>

---

## Why this exists

The Model Context Protocol lets AI agents call real tools — but the tooling
around it is thin. Today, wrapping an existing API as an MCP server means
hand-writing a pile of glue: a tool schema per endpoint, input validation, an
HTTP client, auth wiring, a transport, a Dockerfile — and then debugging why your
agent can't call any of it.

That work is mechanical, error-prone, and **already described by your API's own
spec**. mcpgen reads the spec and does it for you — the way it should be done:
every input Zod-validated, every upstream URL built safely, credentials from the
environment, and an automated check against the OWASP secure-MCP checklist.

It also tests what it generates. mcpgen **installs, builds and boots** every
server, calls each tool twice against a mock API, and compares every request
with what your spec describes. With an API key, the model repairs failures.

## Does it work on real APIs?

Measured on 23 December 2026, without an API key, on random OpenAPI 3 specs from
[APIs-guru](https://github.com/APIs-guru/openapi-directory):

|                                      | mcpgen 0.1.0 |   mcpgen 0.1.1 |
| ------------------------------------ | -----------: | -------------: |
| Working server, 40 specs             |     22 of 40 |   **39 of 40** |
| Operations that send a wrong request | 660 of 3,763 | **0 of 3,763** |
| Working server, 40 other specs       | not measured |   **40 of 40** |
| Wrong requests, those 40 other specs | not measured | **0 of 1,372** |

0.1.0 could not build 18 of the first 40, so its wrong requests were counted with
those crashes fixed. The first 40 were used to find and fix the bugs, so the 40 others are the fairer
number. The one spec that fails has no endpoints. "Wrong" is judged by mcpgen's
own mock API, not by the real ones; 7,273 of 7,320 requests also matched what
[FastMCP](https://github.com/jlowin/fastmcp) 4.2.11 sends. What the audit found
is in [`docs/incidents.md`](./docs/incidents.md). Run it yourself:

```bash
pnpm build && node scripts/bench-real-apis.mjs
```

What this does not cover: responses from real APIs, GraphQL and code sources, and
servers written with an API key. A large API still gets one tool per endpoint.

## Quickstart

Requires **Node 20+**. An `ANTHROPIC_API_KEY` is optional (without one, mcpgen
generates in a deterministic offline mode).

```bash
npx mcpgenx doctor                                          # 1. check your env
npx mcpgenx generate ./openapi.yaml --out ./my-server      # 2. generate + verify
cd my-server && npm install && npm run build && node dist/server.js   # 3. run
```

Prefer to be walked through it? `npx mcpgenx init` is a guided wizard.

→ **Full docs: [mcpgen-cli.vercel.app](https://mcpgen-cli.vercel.app)** —
[quickstart](https://mcpgen-cli.vercel.app/quickstart) ·
[concepts](https://mcpgen-cli.vercel.app/concepts) ·
[guides](https://mcpgen-cli.vercel.app/guides/openapi) ·
[connect a client](https://mcpgen-cli.vercel.app/connect)

## Features

- **Three inputs, one engine** — OpenAPI 3.0/3.1, GraphQL SDL/introspection,
  and Express/Fastify code all normalize to a shared IR.
- **Typed & validated** — Zod-validated inputs, one safe `http.ts` request
  builder, env-sourced credentials. No raw string interpolation into URLs.
- **Self-verifying** — install → build → boot → call every tool twice against a
  mock API that checks each request, with model-driven repair on failure.
- **Deploy configs** — every server ships a Dockerfile, Compose, and Fly /
  Render / Railway configs, plus a `/healthz` probe.
- **Connects everywhere** — copy-paste config for Claude Desktop, Cursor, and
  VS Code is generated into each server's README.
- **Security checks** — text from a spec is escaped everywhere, and generated code passes an automated OWASP secure-MCP
  audit; mcpgen's own source is linted by the same rules.
- **Works offline** — no API key? Generation falls back to a deterministic,
  IR-only path.
- **CLI + Web** — a polished `mcpgen` CLI and a paste-and-download web UI.

## How it works

```text
 source ──▶ parse ──▶  IR  ──▶ plan ──▶ synthesize ──▶ assemble ──▶ verify ──▶ server
(openapi/  (no LLM)   (tools +        (Claude)    (Zod + handlers)  (templates) (install·build·
 graphql/              metadata)                                                  boot·smoke + repair)
 repo)
```

Parsing is deterministic and LLM-free; the model proposes the tool set and writes
handler bodies (with a deterministic fallback); assembly renders real templates;
and verification builds, starts and calls the result. See
**[Concepts](https://mcpgen-cli.vercel.app/concepts)** and
**[Architecture](https://mcpgen-cli.vercel.app/architecture)**.

## Why not hand-write it?

|                            | Hand-writing an MCP server  | **mcpgen**                            |
| -------------------------- | --------------------------- | ------------------------------------- |
| Time to first server       | hours per API               | one command                           |
| Tool schema per endpoint   | write & maintain by hand    | generated from the spec               |
| Input validation           | you write the Zod           | Zod for every input, always           |
| Auth & URL building        | easy to get subtly wrong    | one shared, tested path               |
| "Does it actually run?"    | find out in your agent      | install·build·boot·smoke-tested first |
| Deploy config              | DIY Dockerfile/Compose/Fly… | shipped in the box                    |
| Security baseline          | up to you                   | OWASP secure-MCP audit by default     |
| Stays in sync with the API | manual                      | re-run on the new spec                |

## Monorepo layout

| Path                                         | Description                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [`packages/core`](./packages/core)           | Generation engine — a pure, reusable library (parse · plan · synth · assemble · verify · audit). |
| [`packages/cli`](./packages/cli)             | The `mcpgen` command (commander). Thin — parses args, calls core.                                |
| [`packages/templates`](./packages/templates) | MCP server code templates the engine renders.                                                    |
| [`apps/web`](./apps/web)                     | Next.js 15 web UI — paste an API, download a server.                                             |
| [`apps/api`](./apps/api)                     | Thin `node:http` backend the web UI calls.                                                       |
| [`apps/docs`](./apps/docs)                   | Documentation site (Nextra 4).                                                                   |

## Local development

```bash
pnpm install && pnpm build && pnpm lint && pnpm typecheck && pnpm test
```

Two extra gates also run in CI:

```bash
pnpm test:coverage   # enforces engine + verify coverage thresholds
pnpm security:lint   # OWASP secure-MCP audit (needs a prior build)
```

See [`CONTRIBUTING.md`](./CONTRIBUTING.md) and, for the full architecture record,
[`CLAUDE.md`](./CLAUDE.md).

## Roadmap

mcpgen generates TypeScript MCP servers. Review a generated server before you
rely on it (each one ships a `SECURITY.md` with a checklist). Next up:

- **Stateless Streamable HTTP** for the [2025-06-18 / 2026-07-28 MCP spec](https://modelcontextprotocol.io) — horizontally scalable, no per-session server state.
- **Python / FastMCP output** — generate a [FastMCP](https://github.com/jlowin/fastmcp) server alongside the TypeScript one.
- Richer GraphQL selection-set control and gRPC/AsyncAPI inputs.
- A hosted "paste a spec, get a server" playground.

Have a request? [Open an issue](https://github.com/MobsLInep/mcpgen/issues) —
look for [`good first issue`](https://github.com/MobsLInep/mcpgen/labels/good%20first%20issue)
if you'd like to contribute.

## Contributing

PRs welcome! Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and our
[Code of Conduct](./CODE_OF_CONDUCT.md). Then look for a
[good first issue](https://github.com/MobsLInep/mcpgen/labels/good%20first%20issue).

## Security

Found a vulnerability? See [`SECURITY.md`](./SECURITY.md) for responsible
disclosure. The [threat model](./THREAT_MODEL.md) maps each control to code.

## License

[MIT](./LICENSE) © mcpgen contributors.
