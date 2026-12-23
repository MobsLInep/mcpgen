/** One name used in two places must become two arguments, never one. */
import { describe, expect, it } from "vitest";
import { OfflineToolchain } from "../../test/helpers/offline-toolchain.js";
import { argKey } from "../ir.js";
import { codeSource } from "../parsers/code.js";
import { openApiSource } from "../parsers/openapi.js";
import { sampleToolInput } from "../verify/sample.js";
import { verifyProject } from "../verify/verify.js";
import { generateProject } from "./engine.js";
import type { LlmRequest } from "./llm.js";
import {
  buildHandlerBody,
  buildInputShape,
  synthesizeTool,
} from "./synthesize.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const string = { type: "string" };

function parse(parameters: unknown[], requestBody?: unknown) {
  return openApiSource({
    data: {
      openapi: "3.0.0",
      info: { title: "Collide", version: "1.0.0" },
      paths: {
        "/users/{id}": {
          post: {
            operationId: "move",
            parameters,
            ...(requestBody ? { requestBody } : {}),
            responses: { "200": { description: "ok" } },
          },
        },
      },
    },
  }).parse();
}

const pathId = { name: "id", in: "path", required: true, schema: string };
const queryId = {
  name: "id",
  in: "query",
  required: true,
  schema: { type: "integer" },
};
const jsonBody = {
  required: true,
  content: { "application/json": { schema: { type: "object" } } },
};

describe("a name used in two places", () => {
  it("gets one key per place, in the schema, the shape and the sample", async () => {
    const tool = (await parse([pathId, queryId])).tools[0]!;
    expect(tool.parameters.map(argKey)).toEqual(["id__path", "id__query"]);
    expect(tool.inputSchema).toEqual({
      type: "object",
      properties: { id__path: string, id__query: { type: "integer" } },
      required: ["id__path", "id__query"],
    });
    expect(buildInputShape(tool)).toContain("id__path: z.string(),");
    expect(buildInputShape(tool)).toContain("id__query: z.number().int(),");
    expect(sampleToolInput(tool)).toEqual({
      id__path: "example",
      id__query: 1,
    });
  });

  it("is still sent to the API under its own name", async () => {
    const tool = (await parse([pathId, queryId])).tools[0]!;
    const body = buildHandlerBody(tool);
    expect(body).toContain("pathParams: { id: args.id__path }");
    expect(body).toContain("query: { id: args.id__query }");
  });

  it("keeps a parameter called body apart from the request body", async () => {
    const queryBody = { name: "body", in: "query", schema: string };
    const tool = (await parse([pathId, queryBody], jsonBody)).tools[0]!;
    expect(tool.parameters.map(argKey)).toEqual([
      "id",
      "body__query",
      "body__body",
    ]);
    const handler = buildHandlerBody(tool);
    expect(handler).toContain("query: { body: args.body__query }");
    expect(handler).toContain("body: args.body__body");
    expect(tool.inputSchema).toMatchObject({
      properties: { body__query: string, body__body: { type: "object" } },
    });
  });

  it("does not reuse a key that another parameter already has", async () => {
    const taken = { name: "id__path", in: "query", schema: string };
    const tool = (await parse([pathId, queryId, taken])).tools[0]!;
    const keys = tool.parameters.map(argKey);
    expect(new Set(keys).size).toBe(3);
    expect(keys).toContain("id__path");
    expect(keys[2]).toBe("id__path");
  });

  it("leaves names alone when they do not collide", async () => {
    const tool = (await parse([pathId], jsonBody)).tools[0]!;
    expect(tool.parameters.map(argKey)).toEqual(["id", "body"]);
    expect(tool.parameters.every((p) => p.argName === undefined)).toBe(true);
  });

  it("is explained to the model", async () => {
    const tool = (await parse([pathId, queryId])).tools[0]!;
    const prompts: string[] = [];
    const client = {
      complete: (request: LlmRequest) => {
        prompts.push(request.messages[0]!.content);
        return Promise.resolve({ text: "{}" });
      },
    };
    await synthesizeTool(client as never, tool, {
      sourceName: tool.name,
      toolName: "move",
      title: "Move",
      description: "Move",
    });
    expect(prompts[0]).toContain('- id__path [path, sent as "id"] required');
    expect(prompts[0]).toContain('- id__query [query, sent as "id"] required');
  });

  it("is also separated for routes found in code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcpgen-code-"));
    try {
      writeFileSync(
        join(dir, "app.ts"),
        'import express from "express";\nconst app = express();\napp.post("/x/:body", () => {});\n',
      );
      const { tools } = await codeSource(dir).parse();
      expect(tools[0]!.parameters.map(argKey)).toEqual([
        "body__path",
        "body__body",
      ]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("compiles and runs", async () => {
    const result = await parse([pathId, queryId], jsonBody);
    const project = await generateProject(result);
    const verification = await verifyProject(result, project.plan, project, {
      toolchain: new OfflineToolchain(),
    });
    expect(verification.ok, verification.report).toBe(true);
  });
});
