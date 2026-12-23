/** Schemas that refer to themselves must not overflow the stack anywhere. */
import { describe, expect, it } from "vitest";
import type { ParseResult } from "../ir.js";
import { openApiSource } from "../parsers/openapi.js";
import { stringifySchema } from "../schema.js";
import { sampleFromSchema } from "../verify/sample.js";
import { generateProject } from "./engine.js";
import type { LlmRequest } from "./llm.js";
import { synthesizeTool } from "./synthesize.js";
import { jsonSchemaToZod } from "./zodgen.js";

/** A tree: `Node` has a list of `Node` and an optional parent `Node`. */
function parseTree(): Promise<ParseResult> {
  const ref = { $ref: "#/components/schemas/Node" };
  return openApiSource({
    data: {
      openapi: "3.0.0",
      info: { title: "Tree", version: "1.0.0" },
      paths: {
        "/nodes": {
          post: {
            operationId: "createNode",
            requestBody: {
              required: true,
              content: { "application/json": { schema: ref } },
            },
            responses: {
              "200": {
                description: "ok",
                content: { "application/json": { schema: ref } },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Node: {
            type: "object",
            required: ["name", "children"],
            properties: {
              name: { type: "string" },
              children: { type: "array", items: ref },
              parent: ref,
            },
          },
        },
      },
    },
  }).parse();
}

const bodySchema = async () =>
  (await parseTree()).tools[0]!.parameters[0]!.schema;

describe("schemas that refer to themselves", () => {
  it("become z.unknown() where they repeat", async () => {
    const zod = jsonSchemaToZod(await bodySchema());
    expect(zod).toContain("name: z.string(),");
    expect(zod).toContain("children: z.array(z.unknown()),");
    expect(zod).toContain("parent: z.unknown().optional(),");
  });

  it("still expand a schema used twice side by side", () => {
    const shared = { type: "string" };
    const zod = jsonSchemaToZod({
      type: "object",
      properties: { a: shared, b: shared },
    });
    expect(zod).toContain("a: z.string().optional(),");
    expect(zod).toContain("b: z.string().optional(),");
  });

  it("sample to a finite value", async () => {
    const schema = await bodySchema();
    expect(sampleFromSchema(schema)).toEqual({ name: "example", children: [] });
    expect(sampleFromSchema(schema, { includeOptional: true })).toEqual({
      name: "example",
      children: [],
    });
  });

  it("sample to a finite value through oneOf", () => {
    const schema: Record<string, unknown> = {};
    schema.oneOf = [schema, { type: "integer" }];
    expect(sampleFromSchema(schema)).toBe(1);
  });

  it("can be written into the model prompt", async () => {
    const candidate = (await parseTree()).tools[0]!;
    const prompts: string[] = [];
    const client = {
      complete: (request: LlmRequest) => {
        prompts.push(request.messages[0]!.content);
        return Promise.resolve({ text: "{}" });
      },
    };
    await synthesizeTool(client as never, candidate, {
      sourceName: candidate.name,
      toolName: "create_node",
      title: "Create",
      description: "Create a node",
    });
    expect(prompts[0]).toContain('"children":{"type":"array","items":{}}');
  });

  it("can be printed as JSON", async () => {
    const result = await parseTree();
    expect(JSON.parse(stringifySchema(result)).tools).toHaveLength(1);
  });

  it("generate a complete project", async () => {
    const project = await generateProject(await parseTree());
    expect(project.toolCount).toBe(1);
  });
});
