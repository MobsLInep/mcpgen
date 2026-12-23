import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CORE_VERSION, describeEngine } from "./index";

describe("@mcpgen/core", () => {
  it("exposes a version", () => {
    expect(CORE_VERSION).toBe("0.1.1");
    for (const name of ["cli", "core", "templates"]) {
      const url = new URL(`../../${name}/package.json`, import.meta.url);
      expect(JSON.parse(readFileSync(url, "utf8")).version).toBe(CORE_VERSION);
    }
  });

  it("describes the engine", () => {
    expect(describeEngine()).toContain("mcpgen core");
  });
});
