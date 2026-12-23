/** The generated package.json must be valid JSON whatever the spec says. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openApiSource } from "../parsers/openapi.js";
import { generateProject } from "./engine.js";

describe("generated package.json", () => {
  it("asks for the versions that the tests build and run with", async () => {
    const result = await openApiSource({
      data: {
        openapi: "3.0.0",
        info: { title: "Versions", version: "1.0.0" },
        paths: {
          "/ping": { get: { responses: { "200": { description: "ok" } } } },
        },
      },
    }).parse();
    const project = await generateProject(result);
    const generated = JSON.parse(project.files.get("package.json")!);
    const runtime = JSON.parse(
      readFileSync(
        new URL("../../../test-runtime/package.json", import.meta.url),
        "utf8",
      ),
    );
    expect(runtime.dependencies).toEqual({
      ...generated.dependencies,
      ...generated.devDependencies,
    });
  });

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
