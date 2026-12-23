/** The generated package.json must be valid JSON whatever the spec says. */
import { describe, expect, it } from "vitest";
import { openApiSource } from "../parsers/openapi.js";
import { generateProject } from "./engine.js";

describe("generated package.json", () => {
  it("survives line breaks, quotes and backslashes in the API description", async () => {
    const description = 'First line.\n\n\tSecond "line" with C:\\path\r\n';
    const result = await openApiSource({
      data: {
        openapi: "3.0.0",
        info: { title: "Multi line", version: "2.x", description },
        paths: {
          "/ping": { get: { responses: { "200": { description: "ok" } } } },
        },
      },
    }).parse();
    const project = await generateProject(result);

    const manifest = JSON.parse(project.files.get("package.json")!);
    expect(manifest.description).toBe(description);
    expect(manifest.version).toBe("2.x");
  });
});
