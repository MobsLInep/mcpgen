/** A source without operations must stop with a clear message. */
import { describe, expect, it } from "vitest";
import { openApiSource } from "../parsers/openapi.js";
import { generateProject } from "./engine.js";

describe("a spec with no endpoints", () => {
  it("stops with a clear message instead of generating a dead server", async () => {
    const result = await openApiSource({
      data: {
        openapi: "3.0.0",
        info: { title: "Empty API", version: "1.0.0" },
        paths: {},
      },
    }).parse();
    await expect(generateProject(result)).rejects.toMatchObject({
      name: "NoOperationsError",
      message: 'No operations found in "Empty API"',
    });
  });
});
