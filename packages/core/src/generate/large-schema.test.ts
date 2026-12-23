/** Real APIs have request bodies with thousands of nested fields. */
import { describe, expect, it } from "vitest";
import { document, operation, send } from "../../test/helpers/send.js";

describe("a very large request body", () => {
  it("compiles", async () => {
    const group = (prefix: string, size: number, inner: object) => ({
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: size }, (_, i) => [`${prefix}_${i}`, inner]),
      ),
    });
    const string = { type: "string" };
    const schema = group(
      "section",
      30,
      group("block", 20, group("a", 20, string)),
    );
    const content = { "application/json": { schema } };
    const spec = document(
      operation("op", { requestBody: { content } }, "post"),
    );
    const [sent] = await send(spec, [
      { tool: "op", args: { body: { section_1: { block_1: { a_1: "x" } } } } },
    ]);
    expect(sent).toMatchObject({
      body: '{"section_1":{"block_1":{"a_1":"x"}}}',
    });
  }, 60_000);
});
