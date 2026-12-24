/**
 * OpenAPI says to ignore a header parameter called Authorization: credentials
 * belong to the environment, not to the arguments a model fills in.
 */
import { describe, expect, it } from "vitest";
import { document, operation, send } from "../../test/helpers/send.js";
import { openApiSource } from "../parsers/openapi.js";
import { generateProject } from "./engine.js";

const authorization = {
  name: "authorization",
  in: "header",
  required: true,
  schema: { type: "string", default: "Bearer <<YOUR_API_KEY_HERE>>" },
};
const trace = { name: "X-Trace", in: "header", schema: { type: "string" } };
const op = operation("op", { parameters: [authorization, trace] });

const parse = async (rest: object) =>
  (await openApiSource({ data: document(op, rest) }).parse()).tools[0]!;

describe("an Authorization header parameter", () => {
  it("is not an argument, and is read from the environment", async () => {
    const env = { MCPGEN_AUTHORIZATION: "Bearer secret" };
    const call = { tool: "op", args: { "X-Trace": "t" } };
    const [sent] = await send(document(op), [call], env);
    expect(sent).toMatchObject({
      headers: { authorization: "Bearer secret", "x-trace": "t" },
    });
    const [without] = await send(document(op), [call]);
    expect(without).not.toHaveProperty("headers.authorization");
  }, 30_000);

  it("is documented, but shown to nobody as an input", async () => {
    const result = await openApiSource({ data: document(op) }).parse();
    expect(result.tools[0]!.parameters.map((p) => p.name)).toEqual(["X-Trace"]);
    expect(JSON.stringify(result.tools[0]!.inputSchema)).not.toMatch(
      /authorization/i,
    );
    const { files } = await generateProject(result);
    expect(files.get(".env.example")).toContain(
      'including any prefix such as "Bearer "\nMCPGEN_AUTHORIZATION=',
    );
  });

  it("adds no second credential when the spec already declares one", async () => {
    const clientCredentials = {
      tokenUrl: "https://auth.example.com/token",
      scopes: {},
    };
    const schemes: [string, object][] = [
      ["bearer", { type: "http", scheme: "bearer" }],
      ["key", { type: "apiKey", in: "header", name: "Authorization" }],
      ["oauth", { type: "oauth2", flows: { clientCredentials } }],
    ];
    for (const [name, scheme] of schemes) {
      const tool = await parse({
        components: { securitySchemes: { [name]: scheme } },
        security: [{ [name]: [] }],
      });
      expect(tool.auth, name).toHaveLength(1);
      expect(tool.parameters.map((p) => p.name)).toEqual(["X-Trace"]);
    }
  });

  it("is added next to a credential that goes somewhere else", async () => {
    const key = { type: "apiKey", in: "query", name: "key" };
    const tool = await parse({
      components: { securitySchemes: { key } },
      security: [{ key: [] }],
    });
    expect(tool.auth.map((a) => a.name)).toEqual(["key", "Authorization"]);
  });

  it("stays an argument when it is not a header", async () => {
    const parameters = [{ ...authorization, in: "query" }];
    const data = document(operation("op", { parameters }));
    const { tools } = await openApiSource({ data }).parse();
    expect(tools[0]!.parameters).toHaveLength(1);
  });
});
