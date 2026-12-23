/** Inputs that used to make a regular expression or a table misbehave. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectSource } from "./detect.js";
import { sanitizeToolName } from "./ir.js";
import { fallbackPlan } from "./generate/engine.js";
import { openApiSource } from "./parsers/openapi.js";
import { openApiExampleMock } from "./verify/mock.js";
import { renderReport } from "./verify/report.js";

/** Milliseconds a call takes. */
async function time(run: () => unknown): Promise<number> {
  const started = performance.now();
  await run();
  return performance.now() - started;
}

describe("long names from a spec", () => {
  it("are cleaned up in linear time", async () => {
    const name = `a${"-".repeat(200_000)}b`;
    expect(await time(() => sanitizeToolName(name))).toBeLessThan(500);
    expect(sanitizeToolName("--__a-b__--")).toBe("a-b");
    expect(sanitizeToolName("--__--")).toBe("tool");
  });

  it("do not slow down the mock's routes", async () => {
    const result = await openApiSource({
      data: {
        openapi: "3.0.0",
        info: { title: "x", version: "1" },
        paths: {
          "/a.b/{id}.{ext}/": {
            get: {
              parameters: [
                ...["id", "ext"].map((name) => ({
                  name,
                  in: "path",
                  required: true,
                  schema: { type: "string" },
                })),
              ],
              responses: { "200": { description: "ok" } },
            },
          },
        },
      },
    }).parse();
    const [tool] = result.tools;
    const path = `/${"{".repeat(100_000)}`;
    const hostile = {
      ...result,
      tools: [
        tool!,
        {
          ...tool!,
          operation: { ...tool!.operation, path },
        },
      ],
    };
    const mock = openApiExampleMock(hostile, fallbackPlan(result));
    let url = "";
    const taken = await time(async () => {
      const upstream = await mock.start();
      url = upstream.url;
      expect(await (await fetch(`${url}/a.b/1.x`)).json()).toEqual({
        ok: true,
      });
      for (const other of ["/aXb/1.x", "/a.b/1", "/a.b/.x", "/a.b/1.x/y"]) {
        expect(await (await fetch(url + other)).json()).toMatchObject({
          mock: true,
        });
      }
      await upstream.close();
    });
    expect(taken).toBeLessThan(1000);
  });
});

describe("the verification report", () => {
  it("keeps a table row in one cell whatever the message contains", () => {
    const report = renderReport({
      ok: false,
      serverName: "x",
      iterations: 1,
      maxRepairs: 0,
      repairs: [],
      stages: [
        {
          stage: "smoke",
          ok: false,
          detail: "a\\|b\r\nc",
          log: "",
          durationMs: 1,
        },
      ],
      generatedAt: "now",
    });
    expect(report).toContain("| ❌ fail | a\\\\\\|b c (1ms) |");
  });
});

describe("detectSource", () => {
  it("still treats a directory as a code repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcpgen-dir-"));
    try {
      expect((await detectSource(dir)).kind).toBe("repo");
      await expect(detectSource(join(dir, "missing"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
