/**
 * The mock must notice every kind of wrong request. These tests send requests by
 * hand, so they do not depend on the generated client.
 *
 * The expected layouts come from the style table in the OpenAPI specification
 * ("Style Values" / "Style Examples"), checked against FastMCP 4.2.11.
 */
import { describe, expect, it } from "vitest";
import { fallbackPlan } from "../generate/engine.js";
import type { ParameterCandidate, ToolCandidate } from "../ir.js";
import { openApiSource } from "../parsers/openapi.js";
import { expectedRequest } from "./expected-request.js";
import { openApiExampleMock } from "./mock.js";

const list = ["blue", "black", "brown"];
const object = { R: 100, G: 200, B: 150 };

function candidate(
  parameters: Partial<ParameterCandidate>[],
  path = "/x",
): ToolCandidate {
  return {
    name: "x",
    description: "",
    operation: { protocol: "http", method: "GET", path },
    parameters: parameters.map((p) => ({
      name: "color",
      location: "query",
      required: false,
      schema: {},
      ...p,
    })),
    inputSchema: {},
    auth: [],
    confidence: 1,
    provenance: { sourceKind: "openapi", locator: "" },
  };
}

describe("expectedRequest — the OpenAPI style table", () => {
  const query: [string, Partial<ParameterCandidate>, unknown, string][] = [
    ["form", {}, "blue", "color=blue"],
    ["form list", {}, list, "color=blue&color=black&color=brown"],
    ["form object", {}, object, "R=100&G=200&B=150"],
    ["form list, joined", { explode: false }, list, "color=blue,black,brown"],
    [
      "form object, joined",
      { explode: false },
      object,
      "color=R,100,G,200,B,150",
    ],
    ["pipe list", { style: "pipeDelimited" }, list, "color=blue|black|brown"],
    ["space list", { style: "spaceDelimited" }, list, "color=blue black brown"],
    [
      "pipe list, split",
      { style: "pipeDelimited", explode: true },
      list,
      "color=blue&color=black&color=brown",
    ],
    [
      "deep object",
      { style: "deepObject" },
      object,
      "color[R]=100&color[G]=200&color[B]=150",
    ],
    ["empty list", {}, [], ""],
    ["left out", {}, undefined, ""],
    [
      "JSON document",
      { contentType: "application/json" },
      { a: [1] },
      'color={"a":[1]}',
    ],
  ];
  it.each(query)("query: %s", (_label, parameter, value, wire) => {
    const { query } = expectedRequest(candidate([parameter]), { color: value });
    expect(query.map((pair) => pair.join("=")).join("&")).toBe(wire);
  });

  const path: [string, Partial<ParameterCandidate>, unknown, string][] = [
    ["simple list", {}, list, "blue,black,brown"],
    ["simple object", {}, object, "R,100,G,200,B,150"],
    ["simple object, split", { explode: true }, object, "R=100,G=200,B=150"],
    ["label list", { style: "label" }, list, ".blue,black,brown"],
    [
      "label object, split",
      { style: "label", explode: true },
      object,
      ".R=100.G=200.B=150",
    ],
    ["matrix", { style: "matrix" }, "blue", ";color=blue"],
    ["matrix list", { style: "matrix" }, list, ";color=blue,black,brown"],
    [
      "matrix list, split",
      { style: "matrix", explode: true },
      list,
      ";color=blue;color=black;color=brown",
    ],
    [
      "matrix object, split",
      { style: "matrix", explode: true },
      object,
      ";R=100;G=200;B=150",
    ],
  ];
  it.each(path)("path: %s", (_label, parameter, value, wire) => {
    const tool = candidate([{ location: "path", ...parameter }], "/x/{color}");
    expect(expectedRequest(tool, { color: value }).path).toEqual([
      "",
      "x",
      wire,
    ]);
  });
});

describe("the strict mock", () => {
  const json = { "Content-Type": "application/json" };
  const spec = {
    openapi: "3.0.0",
    info: { title: "Strict", version: "1.0.0" },
    paths: {
      "/items/{id}": {
        put: {
          operationId: "save",
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "ids",
              in: "query",
              explode: false,
              schema: { type: "array", items: { type: "string" } },
            },
            { name: "X-Trace", in: "header", schema: { type: "string" } },
            { name: "sid", in: "cookie", schema: { type: "string" } },
          ],
          requestBody: {
            content: { "application/json": { schema: { type: "object" } } },
          },
          responses: { "200": { description: "ok" } },
        },
      },
    },
  };
  const minimal = { id: "a/b" };
  const full = {
    id: "a/b",
    ids: ["x", "y"],
    "X-Trace": "t",
    sid: "s",
    body: { n: 1 },
  };
  const good: [string, RequestInit] = [
    "/items/a%2Fb?ids=x,y",
    {
      method: "PUT",
      headers: { ...json, "X-Trace": "t", Cookie: "sid=s" },
      body: '{"n":1}',
    },
  ];

  /** Send requests for the given calls and return what the mock reports. */
  async function problems(
    calls: Record<string, unknown>[],
    requests: [string, RequestInit][],
  ): Promise<string[]> {
    const result = await openApiSource({ data: spec }).parse();
    const plan = fallbackPlan(result);
    const mock = await openApiExampleMock(
      result,
      plan,
      calls.map((args) => ({ tool: "save", args })),
    ).start();
    try {
      for (const [url, init] of requests) await fetch(mock.url + url, init);
      const found = await mock.problems!({
        bootOk: true,
        advertisedTools: ["save"],
        toolResults: calls.map(() => ({
          tool: "save",
          ok: true,
          isError: false,
        })),
        output: "",
        reachesUpstream: true,
      });
      return found.map((p) => `${p.tool}: ${p.message}`);
    } finally {
      await mock.close();
    }
  }

  it("accepts requests that match", async () => {
    const least: [string, RequestInit] = ["/items/a%2Fb", { method: "PUT" }];
    expect(await problems([minimal, full], [least, good])).toEqual([]);
  });

  const changed = (url: string, init: RequestInit = {}) =>
    [url, { ...good[1], ...init }] as [string, RequestInit];
  const headers = good[1].headers as Record<string, string>;
  const without = (name: string) =>
    Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));
  const wrong: [string, [string, RequestInit], string][] = [
    [
      "method",
      changed(good[0], { method: "POST" }),
      "method: expected PUT, got POST",
    ],
    [
      "path",
      changed("/items/a/b?ids=x,y"),
      "path: expected /items/a%2Fb, got /items/a/b",
    ],
    [
      "query layout",
      changed("/items/a%2Fb?ids=x&ids=y"),
      "query: expected ids=x,y, got ids=x&ids=y",
    ],
    [
      "undeclared query parameter",
      changed("/items/a%2Fb?ids=x,y&extra=1"),
      "query: expected ids=x,y, got ids=x,y&extra=1",
    ],
    [
      "missing header",
      changed(good[0], { headers: without("X-Trace") }),
      "header x-trace: expected t, got nothing",
    ],
    [
      "missing cookie",
      changed(good[0], { headers: without("Cookie") }),
      "cookies: expected sid=s, got nothing",
    ],
    [
      "content type",
      changed(good[0], {
        headers: { ...headers, "Content-Type": "text/plain" },
      }),
      "content type: expected application/json, got text/plain",
    ],
    [
      "body",
      changed(good[0], { body: '{"n":2}' }),
      "body.n: expected 1, got 2",
    ],
  ];
  it.each(wrong)("reports a wrong %s", async (_label, request, message) => {
    const found = await problems([full], [request]);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(message);
  });

  it("reports an optional header sent as the text undefined", async () => {
    const [found] = await problems(
      [minimal],
      [
        [
          "/items/a%2Fb",
          { method: "PUT", headers: { "X-Trace": "undefined" } },
        ],
      ],
    );
    expect(found).toContain(
      "header x-trace: expected it to be left out, got undefined",
    );
  });

  it("reports arguments that were dropped, even if a smaller call matches", async () => {
    // Both requests look like the minimal call: the cookie never went out.
    const least: [string, RequestInit] = ["/items/a%2Fb", { method: "PUT" }];
    const found = await problems(
      [minimal, { ...minimal, sid: "s" }],
      [least, least],
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("cookies: expected sid=s, got nothing");
  });

  it("accepts a very long query string", async () => {
    // Some real APIs take a whole invoice as query parameters.
    const ids = Array.from({ length: 5000 }, (_, i) => `item-${i}`);
    const url = `/items/a%2Fb?ids=${ids.join(",")}`;
    expect(
      await problems([{ ...minimal, ids }], [[url, { method: "PUT" }]]),
    ).toEqual([]);
  });

  it("reports a call that never reached the API", async () => {
    expect(await problems([minimal], [])).toEqual([
      "save: expected PUT /items/a%2Fb, but no request arrived",
    ]);
  });
});
