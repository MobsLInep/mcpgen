/**
 * What the generated server sends for query, path and cookie parameters.
 * Expected values follow the style table of the OpenAPI specification, and
 * FastMCP 4.2.11 sends the same parameters.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { document, operation, send } from "../../test/helpers/send.js";

const string = { type: "string" };
const array = { type: "array", items: string };
const object = {
  type: "object",
  properties: { R: { type: "integer" }, G: string },
};
/** Values that contain the delimiters themselves. */
const list = ["a", "b c", "d,e|f"];
const color = { R: 100, G: "x y" };

/** `[label, parameter, value, expected query or path]` */
type Case = readonly [string, object, unknown, string];

const lists: Case[] = [
  ["list, default", { schema: array }, list, "?q=a&q=b%20c&q=d%2Ce%7Cf"],
  [
    "list, explode: false",
    { schema: array, explode: false },
    list,
    "?q=a,b%20c,d%2Ce%7Cf",
  ],
  [
    "list, pipeDelimited",
    { schema: array, style: "pipeDelimited", explode: false },
    ["a", "b c"],
    "?q=a%7Cb%20c",
  ],
  [
    "list, spaceDelimited",
    { schema: array, style: "spaceDelimited", explode: false },
    ["a", "b"],
    "?q=a%20b",
  ],
  [
    "list, pipeDelimited with explode: true",
    { schema: array, style: "pipeDelimited", explode: true },
    ["a", "b"],
    "?q=a&q=b",
  ],
  ["empty list", { schema: array, explode: false }, [], ""],
  ["zero", { schema: { type: "integer" } }, 0, "?q=0"],
];

/** Send every case in one server and return the part after the operation. */
function table(name: string, cases: readonly Case[], location = "query") {
  describe(name, () => {
    const sent: string[] = [];
    beforeAll(async () => {
      const paths = cases.map(([, parameter], i) => {
        const inPath = location === "path";
        const [path, item] = Object.entries(
          operation(`op${i}`, {
            parameters: [
              { name: "q", in: location, required: inPath, ...parameter },
            ],
          }),
        )[0]!;
        return { [inPath ? `${path}/{q}` : path]: item };
      });
      const results = await send(
        document(Object.assign({}, ...paths)),
        cases.map(([, , q], i) => ({ tool: `op${i}`, args: { q } })),
      );
      results.forEach((r, i) => {
        sent.push("error" in r ? r.error : r.line.replace(`GET /op${i}`, ""));
      });
    }, 30_000);
    cases.forEach(([label, , , wire], i) => {
      it(label, () => expect(sent[i]).toBe(wire));
    });
  });
}

table("query lists", lists);

const deep = { style: "deepObject", explode: true };
table("query objects", [
  ["object, default", { schema: object }, color, "?R=100&G=x%20y"],
  [
    "object, explode: false",
    { schema: object, explode: false },
    color,
    "?q=R,100,G,x%20y",
  ],
  [
    "object, deepObject",
    { schema: object, ...deep },
    color,
    "?q%5BR%5D=100&q%5BG%5D=x%20y",
  ],
  // OpenAPI does not define nested values; FastMCP sends them as JSON.
  [
    "nested object",
    { schema: { type: "object" } },
    { a: { b: 1 }, l: ["x"] },
    `?a=${encodeURIComponent('{"b":1}')}&l=${encodeURIComponent('["x"]')}`,
  ],
  [
    "nested object, deepObject",
    { schema: { type: "object" }, ...deep },
    { a: { b: 1 } },
    `?q%5Ba%5D=${encodeURIComponent('{"b":1}')}`,
  ],
  [
    "list of objects",
    { schema: { type: "array", items: { type: "object" } } },
    [{ a: 1 }],
    `?q=${encodeURIComponent('{"a":1}')}`,
  ],
  [
    "JSON document",
    { content: { "application/json": { schema: { type: "object" } } } },
    { a: [1] },
    `?q=${encodeURIComponent('{"a":[1]}')}`,
  ],
]);

const styled = (style: string, explode: boolean, schema: object) => ({
  schema,
  style,
  explode,
});
table(
  "path parameters",
  [
    ["text", { schema: string }, "a/b c", "/a%2Fb%20c"],
    ["list", { schema: array }, ["a", "b,c"], "/a,b%2Cc"],
    ["object", { schema: object }, color, "/R,100,G,x%20y"],
    [
      "object, explode: true",
      styled("simple", true, object),
      color,
      "/R=100,G=x%20y",
    ],
    ["label list", styled("label", false, array), ["a", "b"], "/.a,b"],
    ["label list, split", styled("label", true, array), ["a", "b"], "/.a.b"],
    [
      "label object, split",
      styled("label", true, object),
      color,
      "/.R=100.G=x%20y",
    ],
    ["matrix text", styled("matrix", false, string), "a", "/;q=a"],
    ["matrix list", styled("matrix", false, array), ["a", "b"], "/;q=a,b"],
    [
      "matrix list, split",
      styled("matrix", true, array),
      ["a", "b"],
      "/;q=a;q=b",
    ],
    [
      "matrix object, split",
      styled("matrix", true, object),
      color,
      "/;R=100;G=x%20y",
    ],
  ],
  "path",
);

describe("other places that take objects", () => {
  it("follows the encoding object of a form", async () => {
    const schema = {
      type: "object",
      properties: { tags: array, nested: object, plain: object },
    };
    const encoding = {
      tags: { style: "form", explode: false },
      nested: { style: "deepObject", explode: true },
    };
    const content = {
      "application/x-www-form-urlencoded": { schema, encoding },
    };
    const spec = document(
      operation("form", { requestBody: { content } }, "post"),
    );
    const body = { tags: ["x", "y"], nested: { R: 1 }, plain: { R: 2 } };
    const [sent] = await send(spec, [{ tool: "form", args: { body } }]);
    expect(sent).toMatchObject({
      body: "tags=x,y&nested%5BR%5D=1&plain=%7B%22R%22%3A2%7D",
    });
  });

  it("writes an object header", async () => {
    const parameters = [
      { name: "X-A", in: "header", schema: object },
      { name: "X-B", in: "header", explode: true, schema: object },
    ];
    const [sent] = await send(document(operation("op", { parameters })), [
      { tool: "op", args: { "X-A": color, "X-B": color } },
    ]);
    expect(sent).toMatchObject({
      headers: { "x-a": "R,100,G,x y", "x-b": "R=100,G=x y" },
    });
  });

  it("refuses a path value that would climb out of the path", async () => {
    const [path, item] = Object.entries(
      operation("op", {
        parameters: [{ name: "q", in: "path", required: true, schema: string }],
      }),
    )[0]!;
    const calls = ["..", "."].map((q) => ({ tool: "op", args: { q } }));
    const sent = await send(document({ [`${path}/{q}/x`]: item }), calls);
    for (const result of sent) {
      expect(result).toHaveProperty(
        "error",
        expect.stringContaining("cannot be . or .."),
      );
    }
  });
});
