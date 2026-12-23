/** Each context must turn hostile text into one inert value. */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { escapeFor, rawCode, renderString } from "@mcpgen/templates";

const HOSTILE = [
  '"; evil(); "',
  "'; evil(); '",
  "`${evil()}`",
  "*/ evil(); /*",
  "a\nevil()\r\nb\u2028evil()\u2029c",
  '\\"; evil(); \\"',
  "x: y # z",
  "<script>evil()</script> [a](javascript:evil()) | `` ` ``",
  "\u202eevil\u007f\u0000",
  "{{HANDLER_BODY:code}} $& $1",
];

/** The value of a TypeScript string literal, or a failure if it is not one. */
function readLiteral(source: string): string {
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.ES2022);
  expect(file.statements).toHaveLength(1);
  const [statement] = file.statements;
  if (
    !statement ||
    !ts.isExpressionStatement(statement) ||
    !ts.isStringLiteral(statement.expression)
  ) {
    throw new Error(`not a single string literal: ${source}`);
  }
  return statement.expression.text;
}

describe("escapeFor", () => {
  it.each(HOSTILE)("keeps %j inside a string in every format", (text) => {
    expect(readLiteral(escapeFor("ts", text))).toBe(text);
    expect(JSON.parse(escapeFor("json", text))).toBe(text);
    expect(parseYaml(`key: ${escapeFor("yaml", text)}`)).toEqual({ key: text });
    // TOML basic strings share JSON's escapes, but DEL must be escaped too.
    expect(escapeFor("toml", text)).toMatch(/^"[^\n\r\u007f]*"$/);
    expect(JSON.parse(escapeFor("toml", text))).toBe(text);
  });

  it.each(HOSTILE)("keeps %j inside a comment", (text) => {
    const escaped = escapeFor("comment", text);
    expect(escaped).not.toContain("*/");
    expect(escaped).not.toMatch(/[\n\r\u2028\u2029\u202e]/);
  });

  it.each(HOSTILE)("keeps %j on its own env line", (text) => {
    expect(escapeFor("env", text)).toMatch(/^[^\s"'`$#\\]*$/);
  });

  it("leaves an ordinary URL alone in an env file", () => {
    const url = "https://api.example.com:8443/v1/{tenant}?a=b&c=%20";
    expect(escapeFor("env", url)).toBe(url);
  });

  it("escapes Markdown text and code spans", () => {
    expect(escapeFor("md", "<b>*x*</b>\n[a](b)")).toBe(
      "\\<b\\>\\*x\\*\\</b\\> \\[a\\](b)",
    );
    expect(escapeFor("md", "# title")).toBe("\\# title");
    expect(escapeFor("md", "1. item")).toBe("1\\. item");
    expect(escapeFor("mdcode", "GET /pets")).toBe("`GET /pets`");
    expect(escapeFor("mdcode", "a``b`c")).toBe("``` a``b`c ```");
    expect(escapeFor("mdcell", "a|b")).toBe("`a\\|b`");
  });

  it("refuses anything but a plain name in a bare slot", () => {
    expect(renderString("{{A}}", { A: "petstore-mcp" })).toBe("petstore-mcp");
    expect(() => renderString("{{A}}", { A: "x\ny" })).toThrow(/plain name/);
  });
});

describe("raw code", () => {
  it("only enters a :code slot, and only when marked", () => {
    expect(renderString("{{A:code}}", { A: rawCode("f();") })).toBe("f();");
    expect(() => renderString("{{A:code}}", { A: "f();" })).toThrow(/rawCode/);
    expect(() => renderString("{{A:ts}}", { A: rawCode("f();") })).toThrow(
      /raw code/,
    );
  });

  it("refuses an unknown context", () => {
    expect(() => renderString("{{A:html}}", { A: "x" })).toThrow(/unknown/);
    expect(() => renderString("{{A:toString}}", { A: "x" })).toThrow(/unknown/);
  });

  it("does not expand slots or $-patterns inside a value", () => {
    expect(renderString("{{A:json}}", { A: "{{B:json}} $&", B: "no" })).toBe(
      '"{{B:json}} $&"',
    );
  });
});
