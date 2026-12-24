/**
 * @fileoverview Deterministic JSON-Schema sampling for verification.
 *
 * Two jobs share one sampler:
 *  - {@link sampleToolInput} produces a safe sample argument object for a tool's
 *    smoke call (all required parameters, filled from their schemas), so the
 *    generated server can be exercised end-to-end without a human picking values.
 *  - {@link sampleFromSchema} synthesizes an example response body from a tool's
 *    output schema, which the mock upstream (see `mock.ts`) returns as a canned
 *    response — so verification never touches the real third-party API.
 *
 * Sampling is fully deterministic (no randomness): the same schema always yields
 * the same value, which keeps verification runs reproducible.
 */
import {
  type JsonSchema,
  type JsonSchemaObject,
  type ParameterCandidate,
  type ToolCandidate,
  argKey,
  carriesFiles,
} from "../ir.js";
import {
  EMPTY_PATH,
  type SchemaPath,
  enter,
  fitsSchema,
  isFileSchema,
  isPlainObject,
  mergeAllOf,
  primaryType,
  scalarEnum,
} from "../schema.js";

/** Options that steer how a value is sampled. */
export interface SampleOptions {
  /** Include optional object properties (default false — required only). */
  readonly includeOptional?: boolean;
  /** Sample `format: binary` strings as named files with binary content. */
  readonly files?: boolean;
}

/** Bytes that are not valid text, so a client that decodes them is caught. */
const SAMPLE_FILE = {
  filename: "example.bin",
  content: Buffer.from([0, 255, 13, 10]).toString("base64"),
  encoding: "base64",
};

/** A string sample tuned to common OpenAPI `format`s. */
function sampleString(schema: JsonSchemaObject): string {
  switch (schema.format) {
    case "date-time":
      return "2024-01-01T00:00:00Z";
    case "date":
      return "2024-01-01";
    case "email":
      return "user@example.com";
    case "uri":
    case "url":
      return "https://example.com";
    case "uuid":
      return "00000000-0000-0000-0000-000000000000";
    default:
      return typeof schema.minLength === "number" && schema.minLength > 7
        ? "x".repeat(schema.minLength)
        : "example";
  }
}

/**
 * A schema with one of its `oneOf`/`anyOf` branches folded in: both apply, so
 * the fields around the branches must not get lost. `undefined` when the branch
 * is for another type, or cannot be described.
 */
function withBranch(
  parent: JsonSchemaObject,
  branch: JsonSchema,
): JsonSchemaObject | undefined {
  if (typeof branch === "boolean") return branch ? parent : undefined;
  const type = primaryType(parent);
  if (type && (primaryType(branch) ?? type) !== type) return undefined;
  // The parent's own examples were tried before and did not fit.
  const own = { ...parent };
  delete own.example;
  delete own.default;
  const required = [own.required, branch.required].flatMap((names) =>
    Array.isArray(names) ? (names as unknown[]) : [],
  );
  const properties = {
    ...(own.properties as object | undefined),
    ...(branch.properties as object | undefined),
  };
  return {
    ...own,
    ...branch,
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
    ...(required.length > 0 ? { required } : {}),
  };
}

/**
 * Synthesize a deterministic example value for a JSON Schema. Honors `example`,
 * `default`, `const`, and `enum` when they fit the schema; otherwise derives a minimal value
 * from `type`. Unknown/empty schemas fall back to a short string. Where a schema
 * contains itself the sample stops: `undefined`, which leaves the property out.
 */
export function sampleFromSchema(
  schema: JsonSchema,
  options: SampleOptions = {},
  path: SchemaPath = EMPTY_PATH,
): unknown {
  if (typeof schema === "boolean") return schema ? {} : undefined;
  if (path.has(schema)) return undefined;
  const inside = enter(path, schema);

  const s = schema;
  if (options.files && isFileSchema(s)) return { ...SAMPLE_FILE };
  // Specs often carry examples of the wrong type, so only use one that fits.
  for (const value of [s.example, s.default, s.const, scalarEnum(s)?.[0]]) {
    if (value !== undefined && fitsSchema(value, s)) return value;
  }

  const merged = Array.isArray(s.allOf) ? mergeAllOf(s) : undefined;
  if (merged && Object.keys(merged.properties as object).length > 0) {
    return sampleFromSchema(merged, options, inside);
  }
  if (Array.isArray(s.allOf) && s.allOf.length > 0) {
    // Every branch applies, so combine them (with the schema's own properties).
    const { allOf, ...own } = s;
    const parts = [
      ...(allOf as JsonSchema[]),
      ...(primaryType(own) ? [own] : []),
    ]
      .map((part) => sampleFromSchema(part, options, inside))
      .filter((part) => part !== undefined);
    return parts.length > 0 && parts.every(isPlainObject)
      ? Object.assign({}, ...parts)
      : parts[0];
  }
  for (const key of ["oneOf", "anyOf"] as const) {
    const { [key]: branches, ...parent } = s;
    if (!Array.isArray(branches) || branches.length === 0) continue;
    // Any branch will do: take the first that has a sample.
    for (const branch of branches as JsonSchema[]) {
      const combined = withBranch(parent, branch);
      if (!combined || inside.has(branch as object)) continue;
      const path = enter(inside, branch as object);
      const value = sampleFromSchema(combined, options, path);
      if (value !== undefined) return value;
    }
    if (primaryType(parent) === undefined) return undefined;
  }

  const type = primaryType(s);
  switch (type) {
    case "object": {
      const out: Record<string, unknown> = {};
      const properties = (s.properties ?? {}) as Record<string, JsonSchema>;
      const required = new Set(
        Array.isArray(s.required) ? (s.required as string[]) : [],
      );
      for (const [key, propSchema] of Object.entries(properties)) {
        if (!options.includeOptional && !required.has(key)) continue;
        const value = sampleFromSchema(propSchema, options, inside);
        if (value !== undefined) out[key] = value;
      }
      return out;
    }
    case "array": {
      const items = s.items as JsonSchema | undefined;
      if (items === undefined) return [];
      const item = sampleFromSchema(items, options, inside);
      return item === undefined ? [] : [item];
    }
    case "integer":
    case "number":
      return typeof s.minimum === "number" ? s.minimum : 1;
    case "boolean":
      return true;
    case "null":
      return null;
    case "string":
      return sampleString(s);
    default:
      return "example";
  }
}

/** Which parameters {@link sampleToolInput} fills in. */
export interface SampleInputOptions {
  /** Fill in the optional parameters and properties too (default false). */
  readonly includeOptional?: boolean;
}

/**
 * Lists of one item look the same in every style (`ids=a`), so repeat the item
 * where the style matters.
 */
function lengthenList(value: unknown, param: ParameterCandidate): unknown {
  const { maxItems } = param.schema as JsonSchemaObject;
  return Array.isArray(value) &&
    value.length === 1 &&
    param.location !== "body" &&
    !(typeof maxItems === "number" && maxItems < 2)
    ? [value[0], value[0]]
    : value;
}

/**
 * Build a safe sample argument object for a tool's smoke call: every required
 * parameter (including a required request body), keyed by the argument name the
 * generated handler reads. Optional parameters are omitted, so the call is
 * minimal, unless `includeOptional` asks for all of them. Either way it satisfies
 * the registered Zod schema.
 */
export function sampleToolInput(
  candidate: ToolCandidate,
  { includeOptional = false }: SampleInputOptions = {},
): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const param of candidate.parameters) {
    if (!param.required && !includeOptional) continue;
    const value = sampleFromSchema(param.schema, {
      includeOptional,
      files: includeOptional && carriesFiles(param),
    });
    if (value === undefined) continue;
    args[argKey(param)] = includeOptional ? lengthenList(value, param) : value;
  }
  return args;
}
