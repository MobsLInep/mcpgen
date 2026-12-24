# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.2] — 2026-12-24

### Changed

- A header parameter called `Authorization` is no longer a tool argument. Set the
  whole header in `MCPGEN_AUTHORIZATION`, for example `Bearer <key>`, unless the
  spec already declares a bearer, basic or OAuth credential.

### Fixed

- GitHub's API failed verification although its server was fine: test values for
  schemas with `anyOf` or `oneOf` left out the fields around them.
- Fields of `anyOf` and `oneOf` branches were dropped when the object also says
  `additionalProperties: false`.

## [0.1.1] — 2026-12-23

**Upgrade if you generate servers from specs you do not control.** In 0.1.0, text
in a spec could run as code on your machine. Regenerate servers made with 0.1.0:
they also use a version of zod with a known vulnerability, and may send wrong
requests.

Measured on 40 random real OpenAPI specs without an API key: 39 give a working
server (0.1.0: 22), and 0 of 3,763 operations send a wrong request (0.1.0: 660,
counted after fixing the crashes).
The remaining spec has no endpoints. Every bug is explained in
[`docs/incidents.md`](./docs/incidents.md).

### Security

- **Code execution from a spec.** The API path, server URL and version were
  inserted into generated source code unescaped, and mcpgen starts the servers it
  generates. A hostile spec could run any code. Every value is now escaped for the
  place it goes into.
- A path argument of `.` or `..` could make a tool call a different endpoint. It
  is now refused.
- Generated servers use zod 4.6.6 or later instead of zod 3, which has a
  high-severity memory exhaustion advisory.
- Very long names in a spec could keep mcpgen busy for seconds.

### Added

- Verification checks every request against the spec, and calls each tool with only
  the required arguments and with all of them.
- File arguments: pass text, or `{ filename, content, encoding: "base64" }`.
- mcpgen warns when a spec has no full server URL, and the server then needs
  `MCPGEN_API_BASE_URL`.
- A benchmark on 40 real APIs (`scripts/bench-real-apis.mjs`), run weekly in CI.

### Changed

- Parameters that share a name are now separate arguments, such as `id__path` and
  `id__query`.
- A spec without endpoints stops with "No operations found".
- Generated servers no longer build `.d.ts` files.

### Fixed

- Specs with a multi-line description, schemas that contain themselves, lists
  inside an enum, examples of the wrong type, very large request bodies, or an
  operation called `index` gave no working server.
- Optional headers that were not given were sent as the text `undefined`.
- Form, multipart, text, XML and binary bodies were sent as JSON.
- Lists and objects ignored `style` and `explode`; objects were sent as
  `[object Object]`.
- Cookie parameters, and API keys in cookies, were not sent as cookies.
- Server URLs such as `//api.example.com` made every call fail, and server
  variables were not filled in.
- Body fields that the schema does not name, or names only in `allOf`, were
  dropped.
- GET requests with a body always failed.
- Path parameters of Express and Fastify routes were not filled in.

## [0.1.0] — 2026-06-23

The first public release of **mcpgen** — generate a working, typed, deployable
MCP server from an OpenAPI spec, GraphQL schema, or code repo.

### Added

- **Input ingestion** — deterministic, LLM-free parsers for OpenAPI 3.0/3.1,
  GraphQL (SDL + introspection), and Express/Fastify code, all normalized to a
  shared IR (`ToolCandidate[]` + metadata). `mcpgen inspect <source>` prints the
  tool candidates.
- **Generation engine** — `mcpgen generate` turns the IR into a complete MCP
  server (MCP SDK v1.x, Zod, stdio + Streamable HTTP) in three stages: plan,
  synthesize, assemble. Claude sits behind an `LlmClient` interface; responses
  are content-addressed and cached. A deterministic offline mode (`--offline`,
  or no API key) always produces a buildable server.
- **Verification & self-repair** — generated servers are installed, built,
  booted, and smoke-tested against a mocked upstream, with model-driven repair of
  the first failing stage (`--verify` on by default, `--max-repairs`).
- **CLI & DX** — `mcpgen init` (guided wizard), `mcpgen doctor` (environment
  checks), `mcpgen completion` (bash/zsh/fish), `--json` output, and friendly,
  actionable errors.
- **Web UI + API** — a Next.js 15 paste-and-download web app over a standalone
  `node:http` API, with live SSE progress and a deterministic fake runner for
  key-free demos.
- **Deploy kit** — every generated server ships a Dockerfile, `.dockerignore`,
  Docker Compose, and Fly / Render / Railway configs with a `/healthz` probe,
  CORS, DNS-rebinding protection, and OAuth 2.1 protected-resource discovery.
  mcpgen itself publishes the `mcpgen` CLI to npm and a web image to GHCR.
- **Security & testing** — an automated OWASP secure-MCP audit (`pnpm
security:lint`), enforced coverage thresholds, property tests (fast-check), a
  6-spec golden suite, adversarial tests, CodeQL, Dependabot, `SECURITY.md`, and
  a STRIDE `THREAT_MODEL.md`.
- **Docs & launch kit** — a Nextra 4 documentation site (`apps/docs`), a polished
  landing README, issue/PR templates, a Contributor Covenant Code of Conduct, and
  a seeded `good first issue` set.

[0.1.2]: https://github.com/MobsLInep/mcpgen/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/MobsLInep/mcpgen/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/MobsLInep/mcpgen/releases/tag/v0.1.0
