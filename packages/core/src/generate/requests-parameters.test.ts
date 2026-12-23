/**
 * What the generated server sends for query, path and cookie parameters.
 * Expected values follow the style table of the OpenAPI specification, and
 * FastMCP 4.2.11 sends the same parameters.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  type SentRequest,
  document,
  operation,
  send,
} from "../../test/helpers/send.js";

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

export type { SentRequest };
export { color, object };
