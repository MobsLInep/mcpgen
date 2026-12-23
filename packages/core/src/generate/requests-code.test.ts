/** Servers generated from Express or Fastify code. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OfflineToolchain } from "../../test/helpers/offline-toolchain.js";
import { codeSource } from "../parsers/code.js";
import { expectedRequest } from "../verify/expected-request.js";
import { verifyProject } from "../verify/verify.js";
import { generateProject } from "./engine.js";

describe("routes found in code", () => {
  it("fill in :name path parameters", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcpgen-code-"));
    try {
      writeFileSync(
        join(dir, "app.ts"),
        'import express from "express";\nconst app = express();\n' +
          'app.get("/users/:id/posts/:id2", () => {});\n',
      );
      const result = await codeSource(dir).parse();
      const [tool] = result.tools;
      expect(expectedRequest(tool!, { id: "a", id2: "b" }).path).toEqual([
        "",
        "users",
        "a",
        "posts",
        "b",
      ]);
      const project = await generateProject(result);
      const verification = await verifyProject(result, project.plan, project, {
        toolchain: new OfflineToolchain(),
      });
      expect(verification.ok, verification.report).toBe(true);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
