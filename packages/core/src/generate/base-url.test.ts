/** The base URL must be complete, or the server must say what is missing. */
import { describe, expect, it } from "vitest";
import { document, operation, send } from "../../test/helpers/send.js";
import { openApiSource } from "../parsers/openapi.js";
import { generateProject } from "./engine.js";

async function generate(servers: unknown) {
  const spec = document(operation("ping", {}), { servers });
  const project = await generateProject(
    await openApiSource({ data: spec }).parse(),
  );
  const config = project.files.get("src/config.ts")!;
  return {
    project,
    /** The default in `process.env.MCPGEN_API_BASE_URL || "<default>"`. */
    baseUrl: /MCPGEN_API_BASE_URL \|\| ("[^"]*")/.exec(config)?.[1],
  };
}

describe("base URL", () => {
  const complete: [string, unknown, string][] = [
    ["a full URL", [{ url: "https://a.example/v1" }], "https://a.example/v1"],
    [
      "a URL without a scheme",
      [{ url: "//api.edrv.io" }],
      "https://api.edrv.io",
    ],
    [
      "the first full URL, when a relative one comes first",
      [{ url: "/" }, { url: "http://anchore.local" }],
      "http://anchore.local",
    ],
    [
      "variables, filled in with their defaults",
      [
        {
          url: "https://{region}.example/{version}",
          variables: { region: { default: "eu" }, version: { default: "v2" } },
        },
      ],
      "https://eu.example/v2",
    ],
  ];
  it.each(complete)("uses %s", async (_label, servers, url) => {
    const { project, baseUrl } = await generate(servers);
    expect(baseUrl).toBe(JSON.stringify(url));
    expect(project.warnings).toEqual([]);
  });

  const incomplete: [string, unknown, string][] = [
    ["is relative", [{ url: "/api/v3" }], "only has a relative URL (/api/v3)"],
    ["is missing", [], "has no server URL"],
    [
      "has a host nobody filled in",
      [{ url: "https://{host}/v1" }],
      "only has a relative URL (https://{host}/v1)",
    ],
  ];
  it.each(incomplete)(
    "asks for one when it %s",
    async (_label, servers, why) => {
      const { project, baseUrl } = await generate(servers);
      expect(baseUrl).toBe('""');
      expect(project.warnings).toHaveLength(1);
      expect(project.warnings[0]).toContain(why);
      expect(project.warnings[0]).toContain("MCPGEN_API_BASE_URL");
      expect(project.files.get("README.md")).toContain(
        '"MCPGEN_API_BASE_URL": "<full-api-url>"',
      );
    },
  );

  it("stops the server from starting without a usable URL", async () => {
    const spec = document(operation("ping", {}), { servers: [{ url: "/v1" }] });
    await expect(send(spec, [], { MCPGEN_API_BASE_URL: "" })).rejects.toThrow(
      /Set MCPGEN_API_BASE_URL to the full URL/,
    );
    await expect(
      send(spec, [], { MCPGEN_API_BASE_URL: "api.example.com" }),
    ).rejects.toThrow(/must start with http/);
  });
});
