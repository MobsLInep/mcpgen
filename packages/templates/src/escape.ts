/**
 * @fileoverview Escaping for every kind of place a template can put a value.
 *
 * Most values come from an API spec, which mcpgen does not trust: mcpgen starts
 * the server it generates, so spec text that escapes its place in a source file
 * would run on the user's machine. Each template slot therefore names its
 * context (`{{API_BASE_URL:ts}}`), and the renderer escapes for it.
 *
 * `ts`, `json`, `yaml` and `toml` produce the whole quoted string, and `mdcode`
 * and `mdcell` the whole code span, so templates must not add their own quotes.
 */

/** Where in a file a value goes. */
export type EscapeContext =
  /** A bare name: only `[A-Za-z0-9 ._-]`, anything else is refused. */
  | "name"
  /** A TypeScript string literal, quotes included. */
  | "ts"
  /** A JSON string, quotes included. */
  | "json"
  /** Text inside a block comment or after `//` or `#`. */
  | "comment"
  /** Markdown text (one line). */
  | "md"
  /** A Markdown code span, backticks included. */
  | "mdcode"
  /** A Markdown code span inside a table cell. */
  | "mdcell"
  /** A YAML string, quotes included. */
  | "yaml"
  /** A TOML string, quotes included. */
  | "toml"
  /** The value of a `KEY=value` line in an env file. */
  | "env";

/** Control characters, every kind of line break, and bidi overrides. */
const UNPRINTABLE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;

const oneLine = (value: string): string => value.replace(UNPRINTABLE, " ");

/** Escape characters that are legal in a JSON string but not in other quotes. */
const quoted = (value: string): string =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** A code span whose fence is longer than any run of backticks inside it. */
function codeSpan(value: string): string {
  const text = oneLine(value);
  const longest = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  const pad = text === "" || longest > 0 ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

const ESCAPERS: Record<EscapeContext, (value: string) => string> = {
  name(value) {
    if (!/^[A-Za-z0-9 ._-]*$/.test(value)) {
      throw new Error(
        `template value is not a plain name: ${JSON.stringify(value)}`,
      );
    }
    return value;
  },
  ts: quoted,
  json: quoted,
  yaml: quoted,
  toml: quoted,
  comment: (value) => oneLine(value).replace(/\*\//g, "*\\/"),
  md: (value) =>
    oneLine(value)
      .trim()
      .replace(/[\\`*_[\]<>|~&]/g, "\\$&")
      // These only mean something at the start of a line.
      .replace(/^([#+=-]|\d+(?=[.)]))/, (m) =>
        /\d/.test(m) ? `${m}\\` : `\\${m}`,
      ),
  mdcode: codeSpan,
  mdcell: (value) => codeSpan(value).split("|").join("\\|"),
  // Env-file readers disagree on quoting, so percent-encode anything that could
  // end the value or be expanded by one of them.
  env: (value) =>
    oneLine(value).replace(/[^\w.~:/?@!&()*+,;=%[\]{}-]/gu, (ch) =>
      Array.from(
        new TextEncoder().encode(ch),
        (byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`,
      ).join(""),
    ),
};

/** Escape untrusted text for one context. */
export function escapeFor(context: EscapeContext, value: string): string {
  return ESCAPERS[context](value);
}

/** Text that goes into a `{{SLOT:code}}` as it is. See {@link rawCode}. */
export class RawCode {
  constructor(readonly text: string) {}
}

/**
 * Mark text as code that mcpgen composed itself, which is the only thing a
 * `{{SLOT:code}}` accepts. Any spec text inside it must already have gone
 * through {@link escapeFor} or `JSON.stringify`.
 */
export function rawCode(text: string): RawCode {
  return new RawCode(text);
}

/** A value for a template slot: untrusted text, or code mcpgen wrote. */
export type TemplateValue = string | RawCode;

const SLOT = /\{\{(\w+)(?::(\w+))?\}\}/g;

/**
 * Fill `{{KEY}}` and `{{KEY:context}}` slots, escaping each value for its
 * context. A slot without a context accepts only plain names. A slot with no
 * matching value is left in place, so a missing one is visible in the output.
 */
export function fillSlots(
  template: string,
  vars: Readonly<Record<string, TemplateValue>>,
): string {
  return template.replace(SLOT, (slot, key: string, context = "name") => {
    if (!Object.prototype.hasOwnProperty.call(vars, key)) return slot;
    const value = vars[key]!;
    if (context === "code") {
      if (value instanceof RawCode) return value.text;
      throw new Error(`${slot} only accepts code marked with rawCode()`);
    }
    if (value instanceof RawCode) {
      throw new Error(`${slot} must not receive raw code`);
    }
    if (!Object.prototype.hasOwnProperty.call(ESCAPERS, context)) {
      throw new Error(`${slot} has an unknown context`);
    }
    return escapeFor(context as EscapeContext, value);
  });
}
