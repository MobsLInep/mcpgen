/** What the generated server sends as cookies. */
import { beforeAll, describe, expect, it } from "vitest";
import {
  type SentRequest,
  document,
  operation,
  send,
} from "../../test/helpers/send.js";

const parameters = [
  { name: "sid", in: "cookie", schema: { type: "string" } },
  {
    name: "ids",
    in: "cookie",
    explode: false,
    schema: { type: "array", items: { type: "string" } },
  },
];

describe("cookies", () => {
  let sent: SentRequest[];
  beforeAll(async () => {
    const securitySchemes = {
      session: { type: "apiKey", in: "cookie", name: "SESSION" },
    };
    const spec = document(operation("op", { parameters }), {
      components: { securitySchemes },
      security: [{ session: [] }],
    });
    const args = { sid: "a b;c", ids: ["x", "y"] };
    const plain = await send(spec, [
      { tool: "op", args: {} },
      { tool: "op", args },
    ]);
    const withKey = await send(spec, [{ tool: "op", args }], {
      MCPGEN_SESSION: "k=1",
    });
    sent = [...plain, ...withKey] as SentRequest[];
  }, 30_000);

  it("are left out when not given", () => {
    expect(sent[0]!.headers).not.toHaveProperty("cookie");
  });

  it("carry the cookie parameters, encoded", () => {
    // FastMCP 4.2.11 sends the same.
    expect(sent[1]!.headers.cookie).toBe("sid=a%20b%3Bc; ids=x,y");
  });

  it("carry an API key that the spec puts in a cookie", () => {
    expect(sent[2]!.headers.cookie).toBe(
      "sid=a%20b%3Bc; ids=x,y; SESSION=k%3D1",
    );
    expect(sent[2]!.headers).not.toHaveProperty("session");
  });
});
