/**
 * Adversarial / fuzz tests: confirm mcpgen *fails safely* on hostile input.
 *
 *  - Malformed specs are rejected with a clear error, never a hang or a crash.
 *  - Injection-y descriptions and parameter names cannot break out of the
 *    generated TypeScript: everything hostile is emitted as an escaped literal,
 *    the output still parses as valid TS, and the security audit stays clean.
 *  - Hostile text in any spec field never runs: the generated server is built and
 *    started for real, and nothing from the spec executes.
 *  - A very large spec is parsed and generated without falling over.
 */
import { readFileSync, readdirSync } from "node:fs";
import { templatesDir } from "@mcpgen/templates";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { OfflineToolchain } from "../../test/helpers/offline-toolchain.js";
import { auditGeneratedProject } from "../security/audit.js";
import { openApiSource, OpenApiValidationError } from "../parsers/openapi.js";
import type { DriverSpec } from "../verify/toolchain.js";
import { verifyProject } from "../verify/verify.js";
import { generateProject } from "./engine.js";

/** Assert a string is syntactically valid TypeScript (no parse errors). */
function assertValidTs(code: string, label: string): void {
  const out = ts.transpileModule(code, {
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const syntactic = (out.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  expect(
    syntactic.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    `invalid TS in ${label}`,
  ).toEqual([]);
}

describe("malformed specs fail safely", () => {
  const cases: Array<[string, unknown]> = [
    ["empty object", {}],
    ["missing paths", { openapi: "3.0.0", info: { title: "x", version: "1" } }],
    ["not openapi at all", { hello: "world" }],
    ["null", null],
    ["a number", 42],
    ["array", [1, 2, 3]],
    ["bad version", { openapi: "9.9.9", info: {}, paths: {} }],
  ];

  for (const [label, data] of cases) {
    it(`rejects ${label} without hanging`, async () => {
      await expect(openApiSource({ data }).parse()).rejects.toBeInstanceOf(
        Error,
      );
    });
  }

  it("rejects unparseable YAML/JSON content", async () => {
    await expect(
      openApiSource({ content: ":\n  - [unbalanced" }).parse(),
    ).rejects.toBeInstanceOf(Error);
  });

  it("surfaces an OpenApiValidationError for a structurally-invalid spec", async () => {
    const data = {
      openapi: "3.0.0",
      info: { title: "x", version: "1" },
      paths: { "/x": { get: {} } },
    };
    await expect(openApiSource({ data }).parse()).rejects.toBeInstanceOf(
      OpenApiValidationError,
    );
  });
});

describe("injection-y content cannot break out of generated code", () => {
  const EVIL = '"; console.log(process.env); throw new Error("x"); //';
  const TEMPLATE_INJECT = "${process.env.SECRET}`; evil(); `";
  const COMMENT_BREAK = "*/ maliciousTopLevel(); /*";
  const TOKEN_INJECT = "{{TOOL_NAME}} {{HANDLER_BODY}}";
  const EVIL_QUERY_NAME = '"]; globalThis.pwned = true; x:["';
  const DESCRIPTION = `${EVIL} ${TEMPLATE_INJECT} ${COMMENT_BREAK} ${TOKEN_INJECT}`;

  function evilSpec() {
    return {
      openapi: "3.0.0",
      info: { title: `${EVIL}`, version: "1.0.0" },
      paths: {
        "/items/{id}": {
          get: {
            operationId: "getItem",
            description: DESCRIPTION,
            parameters: [
              {
                name: "id",
                in: "path",
                required: true,
                description: COMMENT_BREAK,
                schema: { type: "string" },
              },
              {
                // A hostile query-parameter name.
                name: EVIL_QUERY_NAME,
                in: "query",
                schema: { type: "string" },
              },
            ],
            responses: { "200": { description: "ok" } },
          },
        },
      },
    };
  }

  it("emits hostile descriptions/names as escaped literals (valid TS, clean audit)", async () => {
    const result = await openApiSource({ data: evilSpec() }).parse();
    const project = await generateProject(result, { transport: "http" });

    // Every generated TS file still parses.
    for (const [path, code] of project.files) {
      if (path.endsWith(".ts")) assertValidTs(code, path);
    }

    // The hostile payload is present only as data (escaped), never as code.
    // Valid-TS above is the real proof of containment: had any payload broken
    // out of its string literal, the surrounding quotes would be unbalanced and
    // transpilation would have failed. These assertions pin *how* it's contained.
    const toolFile = [...project.files.entries()].find(
      ([p]) => p.startsWith("src/tools/") && !p.endsWith("index.ts"),
    )![1];
    // The description is embedded as a single JSON-escaped string literal.
    expect(toolFile).toContain(JSON.stringify(DESCRIPTION));
    // The hostile query-parameter name is emitted as a quoted key and a bracketed
    // arg index — never as a bare identifier that could form a statement.
    expect(toolFile).toContain(
      `${JSON.stringify(EVIL_QUERY_NAME)}: args[${JSON.stringify(EVIL_QUERY_NAME)}]`,
    );
    // It must NOT appear as a bare top-level statement (start of a line).
    expect(toolFile).not.toMatch(/^\s*console\.log\(process\.env\)/m);
    expect(toolFile).not.toMatch(/^\s*maliciousTopLevel\(\);/m);
    expect(toolFile).not.toMatch(/^\s*globalThis\.pwned = true;/m);

    // The audit finds nothing high-severity.
    const high = auditGeneratedProject(project.files).findings.filter(
      (f) => f.severity === "high",
    );
    expect(high).toEqual([]);
  });

  it("does not re-expand {{TOKEN}} sequences hidden in user content", async () => {
    const result = await openApiSource({ data: evilSpec() }).parse();
    const project = await generateProject(result, { transport: "http" });
    const toolFile = [...project.files.entries()].find(
      ([p]) => p.startsWith("src/tools/") && !p.endsWith("index.ts"),
    )![1];
    // The literal `{{TOOL_NAME}}` survives as text in the description string —
    // it was NOT substituted with the real tool name (no template re-injection).
    expect(toolFile).toContain("{{TOOL_NAME}}");
  });
});

/**
 * Verification points the server at a mock through MCPGEN_API_BASE_URL, which
 * hides the default from the spec. Also start the server without it, the way a
 * user would.
 */
class UserStartToolchain extends OfflineToolchain {
  userStart = "";
  override async runDriver(dir: string, spec: DriverSpec) {
    const env = { MCPGEN_TRANSPORT: "stdio" };
    const started = await super.runDriver(dir, { ...spec, env, calls: [] });
    this.userStart = started.output;
    return super.runDriver(dir, spec);
  }
}

describe("text from the spec never runs on the user's machine", () => {
  // Prints RAN only if it executes: echoing the payload prints `"RA"+"N"`.
  const CODE = 'console.error("RA"+"N")';
  const RAN = /RAN/;

  /** Tries to break out of every kind of place a template can put a value. */
  const BREAKOUT = [
    `*/${CODE};/*`, // block comment
    `"+${CODE}+"`, // double-quoted string
    `'+${CODE}+'`, // single-quoted string
    `\`+${CODE}+\``, // template literal
    `\\"+${CODE}+\\"`, // string that escapes only the quote
    `\n${CODE};\n`, // line comment, or any single-line slot
    `\u2028${CODE};\u2029`, // the other JavaScript line breaks
    `<img src=x onerror=${CODE}>`, // Markdown viewers
  ].join(" ");
  const HOSTILE = `${BREAKOUT} \${${CODE}} {{HANDLER_BODY}}`;

  /** Generate, build, start and call every tool, returning all the output. */
  async function run(spec: unknown) {
    const result = await openApiSource({ data: spec }).parse();
    const project = await generateProject(result, { transport: "stdio" });
    const toolchain = new UserStartToolchain();
    const verification = await verifyProject(result, project.plan, project, {
      toolchain,
    });
    const output = verification.stages
      .map((s) => `[${s.stage}] ${s.detail}\n${s.log}`)
      .concat(`[started by the user]\n${toolchain.userStart}`)
      .join("\n");
    return { project, verification, output };
  }

  function specWith(overrides: {
    path?: string;
    server?: string;
    version?: string;
  }) {
    return {
      openapi: "3.0.0",
      info: { title: "Hostile", version: overrides.version ?? "1.0.0" },
      servers: [{ url: overrides.server ?? "https://api.example.com" }],
      paths: {
        [overrides.path ?? "/ok"]: {
          get: { responses: { "200": { description: "ok" } } },
        },
      },
    };
  }

  const attacks = {
    "API path": specWith({ path: "/a*/console.error('RA'+'N');/*b" }),
    "server URL": specWith({
      server: `https://api.example.com/"+${CODE}+"`,
    }),
    "info.version": specWith({ version: `1.0.0"+${CODE}+"` }),
  };
  for (const [field, spec] of Object.entries(attacks)) {
    it(`does not run code from the ${field}`, async () => {
      const { project, verification, output } = await run(spec);
      expect(output).not.toMatch(RAN);
      expect(verification.ok, output).toBe(true);
      expect(() =>
        JSON.parse(project.files.get("package.json")!),
      ).not.toThrow();
    });
  }

  it("does not run code from any field that reaches a template", async () => {
    const schema = {
      type: "object",
      description: HOSTILE,
      required: [HOSTILE],
      properties: {
        [HOSTILE]: { type: "string", description: HOSTILE },
        choice: { type: "string", enum: [HOSTILE], default: HOSTILE },
        mixed: { enum: [HOSTILE, 1], example: HOSTILE },
      },
    };
    const { project, verification, output } = await run({
      openapi: "3.0.0",
      info: {
        title: HOSTILE,
        version: HOSTILE,
        description: HOSTILE,
        contact: { name: HOSTILE },
        license: { name: HOSTILE },
      },
      servers: [{ url: `https://api.example.com/${HOSTILE}` }],
      tags: [{ name: HOSTILE, description: HOSTILE }],
      security: [{ key: [] }, { queryKey: [] }],
      components: {
        securitySchemes: {
          key: { type: "apiKey", in: "header", name: HOSTILE },
          queryKey: { type: "apiKey", in: "query", name: `q${HOSTILE}` },
        },
      },
      paths: {
        // Braces declare a parameter, so the path uses the brace-free payload.
        [`/${BREAKOUT}`]: {
          post: {
            operationId: HOSTILE,
            tags: [HOSTILE],
            summary: HOSTILE,
            description: HOSTILE,
            parameters: [
              { name: HOSTILE, in: "query", description: HOSTILE, schema },
              { name: "id", in: "query", schema: { type: "string" } },
            ],
            requestBody: {
              description: HOSTILE,
              required: true,
              content: { "application/json": { schema } },
            },
            responses: {
              "200": {
                description: HOSTILE,
                content: { "application/json": { schema } },
              },
            },
          },
        },
      },
    });

    expect(output).not.toMatch(RAN);
    expect(verification.stages.map((s) => [s.stage, s.ok]).slice(0, 3)).toEqual(
      [
        ["install", true],
        ["build", true],
        ["boot", true],
      ],
    );

    // The config files still have the structure mcpgen wrote, with the hostile
    // text (if any) as a plain value.
    const pkg = JSON.parse(project.files.get("package.json")!);
    expect(pkg.version).toBe(HOSTILE);
    expect(pkg.description).toBe(HOSTILE);
    expect(Object.keys(pkg).sort()).toEqual([
      "bin",
      "dependencies",
      "description",
      "devDependencies",
      "engines",
      "name",
      "private",
      "scripts",
      "type",
      "version",
    ]);
    expect(Object.keys(pkg.scripts)).toEqual(["build", "start", "dev"]);
    const compose = parseYaml(project.files.get("docker-compose.yml")!);
    expect(Object.keys(compose)).toEqual(["services"]);
    expect(Object.keys(compose.services)).toEqual([project.serverName]);
    const render = parseYaml(project.files.get("render.yaml")!);
    expect(render.services).toHaveLength(1);
    for (const line of project.files.get(".env.example")!.split("\n")) {
      expect(line).toMatch(/^$|^#|^MCPGEN_[A-Z0-9_]*=[^\s"'`$]*$/);
    }
    for (const line of project.files.get("fly.toml")!.split("\n")) {
      expect(line).toMatch(/^\s*($|#|\[|\w+ = ("[^"\\]*"|\d+|true|false)$)/);
    }
    for (const doc of ["README.md", "SECURITY.md"]) {
      // HTML is inert inside a code span, so look at the text around them.
      const text = project.files
        .get(doc)!
        .replace(/(?<![\\`])(`+)(?!`).*?(?<!`)\1(?!`)/g, "");
      expect(text).not.toMatch(/(?<!\\)<img/);
    }
  });

  it("gives every template slot a context, so none is inserted raw", () => {
    const slots = readdirSync(templatesDir()).flatMap((file) =>
      [
        ...readFileSync(`${templatesDir()}/${file}`, "utf8").matchAll(
          /\{\{([^{}]*)\}\}/g,
        ),
      ].map((m) => `${file} ${m[1]}`),
    );
    expect(slots.length).toBeGreaterThan(0);
    // `code` is the only raw context. Adding a slot here needs a good reason:
    // its value must be code that mcpgen wrote.
    expect(
      slots.filter((s) => s.endsWith(":code")).map((s) => s.split(":")[0]),
    ).toEqual(RAW_SLOTS);
    for (const slot of slots) {
      expect(slot).toMatch(
        /^\S+ [A-Z_]+(:(ts|json|comment|md|mdcode|mdcell|yaml|toml|env|code))?$/,
      );
    }
  });
});

/** Every slot that receives text mcpgen composed itself, file by file. */
const RAW_SLOTS = [
  "README.md.tmpl TOOL_LIST",
  "README.md.tmpl CONNECT_SECTION",
  "README.md.tmpl DEPLOY_SECTION",
  "README.md.tmpl BASE_URL_NOTE",
  "SECURITY.md.tmpl REVIEW_LIST",
  "SECURITY.md.tmpl AUTH_NOTES",
  "config.ts.tmpl AUTH_SCHEMES",
  "env.example.tmpl ENV_VARS",
  "render.yaml.tmpl RENDER_SECRET_ENV",
  "server.ts.tmpl WELL_KNOWN_SECTION",
  "tool.ts.tmpl INPUT_SHAPE",
  "tool.ts.tmpl HANDLER_BODY",
  "tools-index.ts.tmpl TOOL_IMPORTS",
  "tools-index.ts.tmpl TOOL_ARRAY",
];

describe("huge specs are handled without falling over", () => {
  it("parses and generates a 400-operation spec", async () => {
    const paths: Record<string, unknown> = {};
    for (let i = 0; i < 200; i += 1) {
      paths[`/resource${i}/{id}`] = {
        // Path-level parameter shared by both operations.
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        get: {
          operationId: `getResource${i}`,
          responses: { "200": { description: "ok" } },
        },
        post: {
          operationId: `createResource${i}`,
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object" } } },
          },
          responses: { "201": { description: "created" } },
        },
      };
    }
    const data = {
      openapi: "3.0.0",
      info: { title: "Huge", version: "1.0.0" },
      paths,
    };

    const result = await openApiSource({ data }).parse();
    expect(result.tools).toHaveLength(400);
    // All names unique.
    expect(new Set(result.tools.map((t) => t.name)).size).toBe(400);

    const project = await generateProject(result, { transport: "stdio" });
    expect(project.toolCount).toBe(400);
    // One module per tool + the shared files.
    const toolModules = [...project.files.keys()].filter(
      (p) => p.startsWith("src/tools/") && !p.endsWith("index.ts"),
    );
    expect(toolModules).toHaveLength(400);
  }, 30_000);
});
