/** What the generated server sends as a request body. */
import { beforeAll, describe, expect, it } from "vitest";
import {
  type SentRequest,
  document,
  operation,
  send,
} from "../../test/helpers/send.js";

const string = { type: "string" };
const file = { type: "string", format: "binary" };
const fields = {
  text: string,
  count: { type: "integer" },
  flag: { type: "boolean" },
  tags: { type: "array", items: string },
  nested: { type: "object", properties: { a: { type: "integer" } } },
};
const values = {
  text: 'a b&c="d"',
  count: 1,
  flag: false,
  tags: ["x", "y"],
  nested: { a: 1 },
};

function body(id: string, contentType: string, schema: object, more = {}) {
  const content = { [contentType]: { schema, ...more } };
  return operation(id, { requestBody: { required: true, content } }, "post");
}

const spec = document({
  ...body("form", "application/x-www-form-urlencoded", {
    type: "object",
    properties: fields,
  }),
  ...body(
    "upload",
    "multipart/form-data",
    {
      type: "object",
      properties: {
        ...fields,
        file,
        photos: { type: "array", items: file },
      },
    },
    { encoding: { file: { contentType: "application/pdf, image/png" } } },
  ),
  ...body("plain", "text/plain; charset=utf-8", string),
  ...body("raw", "application/octet-stream", file),
  ...body("xml", "application/xml", {
    type: "object",
    properties: { a: string },
  }),
  ...body("vendor", "application/vnd.api+json", {
    type: "object",
    properties: { a: string },
  }),
});

const base64 = Buffer.from([0, 255, 13, 10]).toString("base64");

describe("request bodies", () => {
  const sent: Record<string, SentRequest> = {};
  beforeAll(async () => {
    const calls = [
      { id: "form", tool: "form", args: { body: values } },
      {
        id: "upload",
        tool: "upload",
        args: {
          body: {
            ...values,
            file: { filename: 'r"1.pdf', content: base64, encoding: "base64" },
            photos: ["one", { filename: "two.txt", content: "two" }],
          },
        },
      },
      { id: "plain", tool: "plain", args: { body: "héllo" } },
      {
        id: "raw",
        tool: "raw",
        args: { body: { content: base64, encoding: "base64" } },
      },
      { id: "xml", tool: "xml", args: { body: "<a>1</a>" } },
      { id: "vendor", tool: "vendor", args: { body: { a: "1" } } },
    ];
    const results = await send(spec, calls);
    results.forEach((result, i) => {
      if ("error" in result)
        throw new Error(`${calls[i]!.id}: ${result.error}`);
      sent[calls[i]!.id] = result;
    });
  }, 30_000);

  it("sends a form as urlencoded fields", () => {
    expect(sent.form!.headers["content-type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    // FastMCP 4.2.11 sends the same fields.
    expect(sent.form!.body).toBe(
      "text=a%20b%26c%3D%22d%22&count=1&flag=false&tags=x&tags=y&nested=%7B%22a%22%3A1%7D",
    );
  });

  it("sends an upload as multipart, with a filename on every file", () => {
    const type = sent.upload!.headers["content-type"]!;
    const boundary = /^multipart\/form-data; boundary=(\S+)$/.exec(type)![1]!;
    const parts = sent
      .upload!.bytes.toString("latin1")
      .split(`--${boundary}`)
      .slice(1);
    const part = (name: string, rest: string, content: string) =>
      `\r\nContent-Disposition: form-data; name="${name}"${rest}\r\n\r\n${content}\r\n`;
    const binary = "\r\nContent-Type: application/octet-stream";
    expect(parts).toEqual([
      part("text", "", 'a b&c="d"'),
      part("count", "", "1"),
      part("flag", "", "false"),
      part("tags", "", "x"),
      part("tags", "", "y"),
      part("nested", "\r\nContent-Type: application/json", '{"a":1}'),
      part(
        "file",
        '; filename="r%221.pdf"\r\nContent-Type: application/pdf',
        "\u0000\u00ff\r\n",
      ),
      part("photos", `; filename="photos"${binary}`, "one"),
      part("photos", `; filename="two.txt"${binary}`, "two"),
      "--\r\n",
    ]);
  });

  it("sends text, bytes and XML as they are", () => {
    expect(sent.plain!.headers["content-type"]).toBe(
      "text/plain; charset=utf-8",
    );
    expect(sent.plain!.body).toBe("héllo");
    expect(sent.raw!.headers["content-type"]).toBe("application/octet-stream");
    expect([...sent.raw!.bytes]).toEqual([0, 255, 13, 10]);
    expect(sent.xml!.headers["content-type"]).toBe("application/xml");
    expect(sent.xml!.body).toBe("<a>1</a>");
  });

  it("keeps the declared JSON media type", () => {
    expect(sent.vendor!.headers["content-type"]).toBe(
      "application/vnd.api+json",
    );
    expect(sent.vendor!.body).toBe('{"a":"1"}');
  });
});
