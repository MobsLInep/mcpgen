/** What the generated server sends for header parameters. */
import { describe, expect, it } from "vitest";
import { document, operation, send } from "../../test/helpers/send.js";

const list = { type: "array", items: { type: "string" } };

describe("header parameters", () => {
  it("are left out when the argument is, and sent as text otherwise", async () => {
    const spec = document(
      operation("op", {
        parameters: [
          { name: "X-Trace", in: "header", schema: { type: "string" } },
          { name: "X-Count", in: "header", schema: { type: "integer" } },
          { name: "X-Tags", in: "header", schema: list },
          { name: "accept", in: "header", schema: { type: "string" } },
        ],
      }),
    );
    const [none, all] = await send(spec, [
      { tool: "op", args: {} },
      {
        tool: "op",
        args: {
          "X-Trace": "t",
          "X-Count": 0,
          "X-Tags": ["a", "b"],
          accept: "text/csv",
        },
      },
    ]);
    expect(none).toMatchObject({ headers: { accept: "application/json" } });
    expect(none).not.toHaveProperty("headers.x-trace");
    expect(none).not.toHaveProperty("headers.x-count");
    expect(all).toMatchObject({
      headers: {
        "x-trace": "t",
        "x-count": "0",
        "x-tags": "a,b",
        // Replaces the default even though the spec spells it in lower case.
        accept: "text/csv",
      },
    });
  });
});
