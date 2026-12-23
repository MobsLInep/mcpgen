/** Some APIs declare a body on GET, which fetch() refuses to send. */
import { describe, expect, it } from "vitest";
import { document, operation, send } from "../../test/helpers/send.js";

describe("a GET request with a body", () => {
  it("is sent, and its response is read", async () => {
    const schema = {
      type: "object",
      properties: { to: { type: "string" } },
    };
    const requestBody = { content: { "application/json": { schema } } };
    const parameters = [
      { name: "X-Trace", in: "header", schema: { type: "string" } },
    ];
    const [sent, plain] = await send(
      document(operation("find", { requestBody, parameters })),
      [
        { tool: "find", args: { body: { to: "é" }, "X-Trace": "t" } },
        { tool: "find", args: {} },
      ],
    );
    // FastMCP 4.2.11 sends the body too.
    expect(sent).toMatchObject({
      line: "GET /find",
      body: '{"to":"é"}',
      headers: { "content-type": "application/json", "x-trace": "t" },
    });
    expect(plain).toMatchObject({ line: "GET /find", body: "" });
  });
});
