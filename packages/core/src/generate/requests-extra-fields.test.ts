/** Fields the schema allows but does not name must reach the API. */
import { describe, expect, it } from "vitest";
import {
  type SentRequest,
  document,
  operation,
  send,
} from "../../test/helpers/send.js";

const properties = { name: { type: "string" } };
const post = (id: string, schema: object) =>
  operation(
    id,
    { requestBody: { content: { "application/json": { schema } } } },
    "post",
  );

describe("fields that the schema does not name", () => {
  it("are sent, unless the schema forbids them", async () => {
    const nested = { type: "object", properties: { inner: { properties } } };
    const spec = document({
      ...post("open", { type: "object", properties }),
      ...post("nested", nested),
      ...post("closed", {
        type: "object",
        properties,
        additionalProperties: false,
      }),
    });
    const extra = { name: "a", note: "b" };
    const sent = (await send(spec, [
      { tool: "open", args: { body: extra } },
      { tool: "nested", args: { body: { inner: extra } } },
      { tool: "closed", args: { body: extra } },
    ])) as SentRequest[];
    expect(sent.map((r) => JSON.parse(r.body))).toEqual([
      extra,
      { inner: extra },
      { name: "a" },
    ]);
  }, 30_000);
});
