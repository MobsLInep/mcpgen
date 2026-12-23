/** An object that is split over allOf must arrive in one piece. */
import { describe, expect, it } from "vitest";
import { document, operation, send } from "../../test/helpers/send.js";
import { sampleFromSchema } from "../verify/sample.js";
import { jsonSchemaToZod } from "./zodgen.js";

const string = { type: "string" };
/** From shipengine: closed on both sides, and requires a field of the other. */
const label = {
  type: "object",
  additionalProperties: false,
  required: ["shipment"],
  properties: { drop_off: string },
  allOf: [
    {
      type: "object",
      additionalProperties: false,
      properties: { shipment: { type: "object" }, carrier: string },
    },
  ],
};

describe("allOf next to properties", () => {
  it("shows and requires the fields of every branch", () => {
    const zod = jsonSchemaToZod(label);
    expect(zod).toContain("drop_off: z.string().optional(),");
    expect(zod).toContain("shipment: z.record(z.string(), z.unknown()),");
    expect(zod).toContain("carrier: z.string().optional(),");
    expect(sampleFromSchema(label)).toEqual({ shipment: {} });
    expect(sampleFromSchema(label, { includeOptional: true })).toEqual({
      drop_off: "example",
      shipment: {},
      carrier: "example",
    });
  });

  it("does not loop when a branch contains the schema itself", () => {
    const schema: Record<string, unknown> = { type: "object", properties: {} };
    schema.allOf = [schema, { type: "object", properties: { a: string } }];
    expect(jsonSchemaToZod(schema)).toContain("a: z.string().optional(),");
    expect(sampleFromSchema(schema, { includeOptional: true })).toEqual({
      a: "example",
    });
  });

  it("sends them all", async () => {
    const content = { "application/json": { schema: label } };
    const spec = document(
      operation("op", { requestBody: { content } }, "post"),
    );
    const body = { shipment: { id: 1 }, carrier: "x", drop_off: "y" };
    const [sent] = await send(spec, [{ tool: "op", args: { body } }]);
    expect(JSON.parse((sent as { body: string }).body)).toEqual(body);
  });
});
