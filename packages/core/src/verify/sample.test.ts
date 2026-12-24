import { describe, expect, it } from "vitest";
import { openApiSource } from "../parsers/openapi.js";
import { fileURLToPath } from "node:url";
import { sampleFromSchema, sampleToolInput } from "./sample.js";

describe("sampleFromSchema", () => {
  it("honors example / default / const / enum before deriving from type", () => {
    expect(sampleFromSchema({ type: "string", example: "hi" })).toBe("hi");
    expect(sampleFromSchema({ type: "number", default: 7 })).toBe(7);
    expect(sampleFromSchema({ const: "fixed" })).toBe("fixed");
    expect(sampleFromSchema({ enum: ["a", "b"] })).toBe("a");
  });

  it("derives minimal values per primitive type", () => {
    expect(sampleFromSchema({ type: "string" })).toBe("example");
    expect(sampleFromSchema({ type: "integer" })).toBe(1);
    expect(sampleFromSchema({ type: "integer", minimum: 5 })).toBe(5);
    expect(sampleFromSchema({ type: "boolean" })).toBe(true);
    expect(sampleFromSchema({ type: "string", format: "date" })).toBe(
      "2024-01-01",
    );
  });

  it("samples required object properties only unless told otherwise", () => {
    const schema = {
      type: "object",
      required: ["name"],
      properties: { name: { type: "string" }, tag: { type: "string" } },
    };
    expect(sampleFromSchema(schema)).toEqual({ name: "example" });
    expect(sampleFromSchema(schema, { includeOptional: true })).toEqual({
      name: "example",
      tag: "example",
    });
  });

  it("samples arrays with a single representative element", () => {
    expect(
      sampleFromSchema({ type: "array", items: { type: "integer" } }),
    ).toEqual([1]);
    // No items → empty array.
    expect(sampleFromSchema({ type: "array" })).toEqual([]);
  });

  it("tunes strings to common formats", () => {
    expect(sampleFromSchema({ type: "string", format: "date-time" })).toBe(
      "2024-01-01T00:00:00Z",
    );
    expect(sampleFromSchema({ type: "string", format: "email" })).toBe(
      "user@example.com",
    );
    expect(sampleFromSchema({ type: "string", format: "uri" })).toBe(
      "https://example.com",
    );
    expect(sampleFromSchema({ type: "string", format: "uuid" })).toBe(
      "00000000-0000-0000-0000-000000000000",
    );
    // Long minLength → padded string of the right length.
    expect(sampleFromSchema({ type: "string", minLength: 10 })).toBe(
      "x".repeat(10),
    );
  });

  it("handles null, boolean whole-schemas, and untyped fallback", () => {
    expect(sampleFromSchema({ type: "null" })).toBeNull();
    expect(sampleFromSchema(true)).toEqual({});
    expect(sampleFromSchema(false)).toBeUndefined();
    expect(sampleFromSchema({})).toBe("example");
  });

  it("samples the first branch of composition keywords", () => {
    expect(sampleFromSchema({ allOf: [{ type: "integer" }] })).toBe(1);
    expect(sampleFromSchema({ oneOf: [{ type: "boolean" }] })).toBe(true);
    expect(sampleFromSchema({ anyOf: [{ type: "string" }] })).toBe("example");
  });

  it("treats a nullable type array by sampling the non-null type", () => {
    expect(sampleFromSchema({ type: ["null", "integer"], minimum: 3 })).toBe(3);
  });
});

const petstore = fileURLToPath(
  new URL("../../test/fixtures/openapi/petstore.yaml", import.meta.url),
);

describe("sampleToolInput (petstore)", () => {
  it("includes required path params and a required body, omits optionals", async () => {
    const { tools } = await openApiSource({ path: petstore }).parse();
    const byName = new Map(tools.map((t) => [t.name, t]));

    // listPets has only optional query params → empty input.
    expect(sampleToolInput(byName.get("listPets")!)).toEqual({});
    // showPetById requires the petId path param.
    expect(sampleToolInput(byName.get("showPetById")!)).toEqual({
      petId: "example",
    });
    // createPet requires a body shaped from NewPet (name required).
    expect(sampleToolInput(byName.get("createPet")!)).toEqual({
      body: { name: "example" },
    });
  });
});

describe("sampleFromSchema — spec examples of the wrong type", () => {
  const body = {
    type: "object",
    required: ["value"],
    properties: { value: { type: "number" } },
  };

  it("ignores an example, default, const or enum that does not fit", () => {
    // From wyjyt: the example for an object body is the JSON as text.
    expect(sampleFromSchema({ ...body, example: '{"value": 1}' })).toEqual({
      value: 1,
    });
    expect(sampleFromSchema({ type: "integer", example: "12" })).toBe(1);
    expect(sampleFromSchema({ type: "string", default: 5 })).toBe("example");
    expect(sampleFromSchema({ type: "boolean", const: "yes" })).toBe(true);
    expect(sampleFromSchema({ type: "string", example: null })).toBe("example");
  });

  it("checks inside objects and lists", () => {
    expect(sampleFromSchema({ ...body, example: { value: "x" } })).toEqual({
      value: 1,
    });
    expect(sampleFromSchema({ ...body, example: {} })).toEqual({ value: 1 });
    expect(
      sampleFromSchema({
        type: "array",
        items: { type: "integer" },
        example: ["a"],
      }),
    ).toEqual([1]);
  });

  it("still uses an example that fits", () => {
    const example = { value: 2.5, note: "extra" };
    expect(sampleFromSchema({ ...body, example })).toEqual(example);
    expect(sampleFromSchema({ enum: ["a", "b"], example: "b" })).toBe("b");
    expect(sampleFromSchema({ enum: ["a", "b"], example: "c" })).toBe("a");
  });

  it("combines the branches of allOf", () => {
    const named = {
      type: "object",
      required: ["name"],
      properties: { name: { type: "string" } },
    };
    expect(sampleFromSchema({ allOf: [body, named] })).toEqual({
      value: 1,
      name: "example",
    });
  });
});

describe("sampleFromSchema — anyOf and oneOf next to other keywords", () => {
  const string = { type: "string" };
  const full = { includeOptional: true };

  it("keeps the fields of the schema around the branches", () => {
    // From GitHub: at least one of the fields must be given.
    const reviewers = {
      type: "object",
      properties: { reviewers: string, teams: string },
      anyOf: [{ required: ["reviewers"] }, { required: ["teams"] }],
    };
    expect(sampleFromSchema(reviewers)).toEqual({ reviewers: "example" });
    expect(sampleFromSchema(reviewers, full)).toEqual({
      reviewers: "example",
      teams: "example",
    });
  });

  it("combines required fields of both, with the narrower type", () => {
    // From GitHub's checks/create.
    const check = {
      type: "object",
      required: ["name"],
      properties: {
        name: string,
        status: { type: "string", enum: ["queued", "completed"] },
      },
      oneOf: [
        {
          required: ["status", "conclusion"],
          properties: { status: { enum: ["completed"] }, conclusion: string },
        },
        { properties: { status: { enum: ["queued"] } } },
      ],
    };
    expect(sampleFromSchema(check)).toEqual({
      name: "example",
      status: "completed",
      conclusion: "example",
    });
  });

  it("keeps the type of a value that is not an object", () => {
    expect(sampleFromSchema({ type: "integer", anyOf: [{ minimum: 3 }] })).toBe(
      3,
    );
    expect(
      sampleFromSchema({ type: "string", oneOf: [{ type: "null" }, {}] }),
    ).toBe("example");
  });

  it("stops when a branch leads back to the schema", () => {
    const node: Record<string, unknown> = {
      type: "object",
      properties: { name: string },
    };
    node.anyOf = [node, { required: ["name"] }];
    expect(sampleFromSchema(node)).toEqual({ name: "example" });
    const loop: Record<string, unknown> = {};
    loop.anyOf = [loop];
    expect(sampleFromSchema(loop)).toBeUndefined();
  });
});
