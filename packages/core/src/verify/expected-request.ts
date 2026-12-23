/**
 * @fileoverview What a tool call should look like on the wire, and how an actual
 * request differs from it.
 *
 * The expected request is worked out from the spec alone. This deliberately does
 * not share code with the generated HTTP client: if both used the same helper, a
 * mistake in it would pass verification.
 */
import { isDeepStrictEqual } from "node:util";
import {
  type ParameterCandidate,
  type ToolCandidate,
  argKey,
  parameterLayout,
} from "../ir.js";
import { allProperties, isFileSchema } from "../schema.js";

/** A request as it arrived at the mock. */
export interface ActualRequest {
  readonly method: string;
  /** Path and query, still percent-encoded. */
  readonly url: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: Buffer;
}

type Pair = readonly [name: string, text: string];

interface Field {
  readonly name: string;
  readonly text?: string;
  /** Set for file parts, which must also carry a filename. */
  readonly bytes?: Buffer;
  /** The filename, when the argument names one. */
  readonly filename?: string;
}

type Body =
  | { readonly kind: "none" }
  | { readonly kind: "json"; readonly value: unknown }
  | { readonly kind: "fields"; readonly fields: readonly Field[] }
  | { readonly kind: "bytes"; readonly bytes: Buffer };

/** The request a tool call should produce. */
export interface ExpectedRequest {
  readonly method: string;
  /** Path segments, decoded. */
  readonly path: readonly string[];
  /** Decoded query parameters. */
  readonly query: readonly Pair[];
  /** Declared headers (lower case); `undefined` means it must be left out. */
  readonly headers: ReadonlyMap<string, string | undefined>;
  readonly cookies: readonly Pair[];
  readonly contentType?: string;
  readonly body: Body;
}

const text = (value: unknown): string =>
  typeof value === "object" && value !== null
    ? JSON.stringify(value)
    : String(value);

const DELIMITER: Record<string, string> = {
  pipeDelimited: "|",
  spaceDelimited: " ",
};

/** The OpenAPI style table for query strings, cookies and form fields. */
function pairs(
  name: string,
  value: unknown,
  { style, explode }: { style: string; explode: boolean },
): Pair[] {
  if (value === undefined || value === null) return [];
  if (typeof value !== "object") return [[name, text(value)]];
  const delimiter = DELIMITER[style] ?? ",";
  if (Array.isArray(value)) {
    if (value.length === 0) return [];
    if (explode || style === "deepObject") {
      return value.map((item) => [name, text(item)]);
    }
    return [[name, value.map(text).join(delimiter)]];
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (style === "deepObject") {
    return entries.map(([key, v]) => [`${name}[${key}]`, text(v)]);
  }
  if (explode) return entries.map(([key, v]) => [key, text(v)]);
  return [[name, entries.flat().map(text).join(delimiter)]];
}

/** The OpenAPI style table for path segments and headers. */
function inline(
  name: string,
  value: unknown,
  { style, explode }: { style: string; explode: boolean },
): string {
  const isList = Array.isArray(value);
  const isObject = typeof value === "object" && value !== null && !isList;
  const entries = isObject ? Object.entries(value) : [];
  const assigned = entries.map(([key, v]) => `${key}=${text(v)}`);
  const items = isList
    ? value.map(text)
    : isObject
      ? entries.flat().map(text)
      : [text(value)];
  if (style === "label") {
    if (!explode) return `.${items.join(",")}`;
    return `.${(isObject ? assigned : items).join(".")}`;
  }
  if (style === "matrix") {
    if (!explode) return `;${name}=${items.join(",")}`;
    return isObject
      ? assigned.map((item) => `;${item}`).join("")
      : items.map((item) => `;${name}=${item}`).join("");
  }
  return (isObject && explode ? assigned : items).join(",");
}

/** Text of a path or header parameter. */
function inlineParameter(p: ParameterCandidate, value: unknown): string {
  return p.contentType
    ? text(value)
    : inline(p.name, value, parameterLayout(p));
}

/** Query or cookie pairs of a parameter. */
function pairParameter(p: ParameterCandidate, value: unknown): Pair[] {
  if (value === undefined || value === null) return [];
  return p.contentType
    ? [[p.name, text(value)]]
    : pairs(p.name, value, parameterLayout(p));
}

/** The bytes of a file argument: text, or `{ content, encoding }`. */
function fileBytes(value: unknown): Buffer {
  if (typeof value === "object" && value !== null && "content" in value) {
    const file = value as { content: unknown; encoding?: string };
    return Buffer.from(
      String(file.content),
      file.encoding === "base64" ? "base64" : "utf8",
    );
  }
  return Buffer.from(text(value));
}

const essence = (contentType: string): string =>
  contentType.split(";")[0]!.trim().toLowerCase();

function expectedBody(p: ParameterCandidate, value: unknown): Body {
  const type = essence(p.contentType ?? "application/json");
  // Leave out undefined values the way JSON does.
  if (/[/+]json$/.test(type) || type.includes("*")) {
    return { kind: "json", value: JSON.parse(JSON.stringify(value)) };
  }
  const isForm = type === "application/x-www-form-urlencoded";
  if (isForm || type === "multipart/form-data") {
    const properties = allProperties(p.schema);
    const fields = Object.entries(value as object).flatMap(([name, item]) => {
      const { style, explode } = p.encoding?.[name] ?? {};
      if (isForm && (style !== undefined || explode !== undefined)) {
        const layout = parameterLayout({ location: "query", style, explode });
        return pairs(name, item, layout).map(
          ([key, value]): Field => ({ name: key, text: value }),
        );
      }
      const schema = properties[name] as { items?: unknown } | undefined;
      return (Array.isArray(item) ? item : [item])
        .filter((one) => one !== undefined && one !== null)
        .map(
          (one): Field =>
            !isForm && (isFileSchema(schema) || isFileSchema(schema?.items))
              ? {
                  name,
                  bytes: fileBytes(one),
                  filename: (one as { filename?: string }).filename,
                }
              : { name, text: text(one) },
        );
    });
    return { kind: "fields", fields };
  }
  return { kind: "bytes", bytes: fileBytes(value) };
}

/** Work out the request a call with `args` should send. */
export function expectedRequest(
  candidate: ToolCandidate,
  args: Readonly<Record<string, unknown>>,
): ExpectedRequest {
  const { operation: op, parameters } = candidate;
  if (op.protocol === "graphql") {
    throw new Error("expectedRequest: only HTTP operations are supported");
  }
  const at = (...locations: string[]) =>
    parameters
      .filter((p) => locations.includes(p.location))
      .map((p) => ({ p, value: args[argKey(p)] }));

  const pathValues = new Map(
    at("path").map(({ p, value }) => [p.name, inlineParameter(p, value)]),
  );
  const body = at("body").find(({ value }) => value !== undefined);
  return {
    method: op.method,
    path: op.path.split("/").map((segment) =>
      // `{name}` in specs, `:name` in routes found in code.
      segment.replace(
        /\{([^{}]+)\}|:(\w+)/g,
        (slot, braced?: string, colon?: string) =>
          pathValues.get(braced ?? colon ?? "") ?? slot,
      ),
    ),
    query: at("query", "arg").flatMap(({ p, value }) =>
      pairParameter(p, value),
    ),
    headers: new Map(
      at("header")
        // OpenAPI: the body decides Content-Type, not a parameter.
        .filter(({ p }) => p.name.toLowerCase() !== "content-type")
        .map(({ p, value }) => [
          p.name.toLowerCase(),
          value === undefined || value === null
            ? undefined
            : inlineParameter(p, value),
        ]),
    ),
    cookies: at("cookie").flatMap(({ p, value }) => pairParameter(p, value)),
    ...(body ? { contentType: body.p.contentType ?? "application/json" } : {}),
    body: body ? expectedBody(body.p, body.value) : { kind: "none" },
  };
}

/** Headers the HTTP client may send on its own when no argument sets them. */
const CLIENT_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "authorization",
  "connection",
  "content-length",
  "cookie",
  "host",
  "user-agent",
]);

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
};

function parsePairs(source: string, separator: string | RegExp): Pair[] {
  return source
    .split(separator)
    .filter((part) => part !== "")
    .map((part) => {
      const [name = "", ...rest] = part.split("=");
      return [decode(name), decode(rest.join("="))];
    });
}

const show = (value: unknown): string => {
  const shown =
    typeof value === "string" ? value : (JSON.stringify(value) ?? "nothing");
  return shown.length > 160 ? `${shown.slice(0, 160)}…` : shown;
};

/** The expected path, with slashes inside a value shown as `%2F`. */
export const showPath = ({ path }: ExpectedRequest): string =>
  path.map((segment) => segment.replaceAll("/", "%2F")).join("/");

const showPairs = (list: readonly Pair[]): string =>
  list.length === 0
    ? "nothing"
    : show(list.map(([name, value]) => `${name}=${value}`).join("&"));

const sorted = (list: readonly Pair[]): string[] =>
  list.map((pair) => JSON.stringify(pair)).sort();

const samePairs = (a: readonly Pair[], b: readonly Pair[]): boolean =>
  isDeepStrictEqual(sorted(a), sorted(b));

/** Where two JSON values first differ, as `.a[0].b: expected x, got y`. */
function firstDifference(
  expected: unknown,
  actual: unknown,
): string | undefined {
  if (isDeepStrictEqual(expected, actual)) return undefined;
  const isContainer = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null;
  if (
    isContainer(expected) &&
    isContainer(actual) &&
    Array.isArray(expected) === Array.isArray(actual)
  ) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of keys) {
      const inner = firstDifference(expected[key], actual[key]);
      if (inner === undefined) continue;
      return `${Array.isArray(expected) ? `[${key}]` : `.${key}`}${inner}`;
    }
  }
  return `: expected ${show(expected)}, got ${show(actual)}`;
}

/** Compare a body, returning what was expected and what arrived. */
async function compareBody(
  expected: ExpectedRequest,
  actual: ActualRequest,
): Promise<string[]> {
  const { body } = expected;
  const arrivedType = String(actual.headers["content-type"] ?? "");
  if (body.kind === "none") {
    return actual.body.length === 0
      ? []
      : [`body: expected none, got ${show(actual.body.toString())}`];
  }
  const wanted = essence(expected.contentType!);
  if (essence(arrivedType) !== wanted && !wanted.includes("*")) {
    return [
      `content type: expected ${wanted}, got ${essence(arrivedType) || "none"}`,
    ];
  }
  if (body.kind === "bytes") {
    return body.bytes.equals(actual.body)
      ? []
      : [
          `body: expected ${show(body.bytes.toString())}, got ${show(actual.body.toString())}`,
        ];
  }
  if (body.kind === "json") {
    let value: unknown;
    try {
      value = JSON.parse(actual.body.toString());
    } catch {
      return [`body: expected JSON, got ${show(actual.body.toString())}`];
    }
    const difference = firstDifference(body.value, value);
    return difference === undefined ? [] : [`body${difference}`];
  }
  if (wanted === "application/x-www-form-urlencoded") {
    const wantedPairs = body.fields.map((f): Pair => [f.name, f.text!]);
    const arrived = parsePairs(actual.body.toString(), "&");
    return samePairs(wantedPairs, arrived)
      ? []
      : [
          `form fields: expected ${showPairs(wantedPairs)}, got ${showPairs(arrived)}`,
        ];
  }

  let form: FormData;
  try {
    form = await new Response(new Uint8Array(actual.body), {
      headers: { "Content-Type": arrivedType },
    }).formData();
  } catch {
    return [
      "body: expected multipart fields, got a body that is not multipart",
    ];
  }
  const problems: string[] = [];
  const names = new Set([...body.fields.map((f) => f.name), ...form.keys()]);
  for (const name of names) {
    const wantedFields = body.fields.filter((f) => f.name === name);
    const arrived = form.getAll(name);
    const matches = await Promise.all(
      wantedFields.map(async (field, index) => {
        const part = arrived[index];
        if (part === undefined) return false;
        if (field.bytes === undefined) return part === field.text;
        return (
          typeof part !== "string" &&
          part.name !== "" &&
          (field.filename ?? part.name) === part.name &&
          field.bytes.equals(Buffer.from(await part.arrayBuffer()))
        );
      }),
    );
    if (arrived.length === wantedFields.length && matches.every(Boolean)) {
      continue;
    }
    const describe = (parts: readonly unknown[]): string =>
      parts.length === 0
        ? "nothing"
        : parts
            .map((part) =>
              typeof part === "string" ? show(part) : "a file with a filename",
            )
            .join(", ");
    problems.push(
      `field "${name}": expected ${describe(
        wantedFields.map((f) => f.text ?? f.bytes),
      )}, got ${describe(arrived)}`,
    );
  }
  return problems;
}

/** Every way a request differs from the expected one. Empty means it matches. */
export async function compareRequest(
  expected: ExpectedRequest,
  actual: ActualRequest,
  /** Credential names that may be in the query or cookies on top of the call. */
  credentials: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const problems: string[] = [];
  if (actual.method !== expected.method) {
    problems.push(`method: expected ${expected.method}, got ${actual.method}`);
  }

  const [rawPath = "", ...rawQuery] = actual.url.split("?");
  const segments = rawPath.split("/").map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  if (!isDeepStrictEqual(segments, expected.path)) {
    problems.push(`path: expected ${showPath(expected)}, got ${rawPath}`);
  }

  const undeclared = (wanted: readonly Pair[]) => (pair: Pair) =>
    !credentials.has(pair[0]) || wanted.some(([name]) => name === pair[0]);
  const query = parsePairs(rawQuery.join("?"), "&").filter(
    undeclared(expected.query),
  );
  if (!samePairs(query, expected.query)) {
    problems.push(
      `query: expected ${showPairs(expected.query)}, got ${showPairs(query)}`,
    );
  }
  const cookies = parsePairs(
    String(actual.headers.cookie ?? ""),
    /;\s*/,
  ).filter(undeclared(expected.cookies));
  if (
    !expected.headers.has("cookie") &&
    !samePairs(cookies, expected.cookies)
  ) {
    problems.push(
      `cookies: expected ${showPairs(expected.cookies)}, got ${showPairs(cookies)}`,
    );
  }

  for (const [name, value] of expected.headers) {
    const arrived = actual.headers[name];
    if (value === undefined) {
      if (arrived !== undefined && !CLIENT_HEADERS.has(name)) {
        problems.push(
          `header ${name}: expected it to be left out, got ${show(arrived)}`,
        );
      }
    } else if (String(arrived ?? "").trim() !== value.trim()) {
      problems.push(
        `header ${name}: expected ${show(value)}, got ${show(arrived)}`,
      );
    }
  }
  problems.push(...(await compareBody(expected, actual)));
  return problems;
}
