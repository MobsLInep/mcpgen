/**
 * @fileoverview Helpers for walking JSON Schemas taken from a dereferenced spec.
 *
 * Dereferencing turns a schema that refers to itself into a real object cycle,
 * so every recursive walk has to remember which schemas it is currently inside.
 */

import type { JsonSchema, JsonSchemaObject } from "./ir.js";

/** The schemas a walk is currently inside, outermost first. */
export type SchemaPath = ReadonlySet<object>;

export const EMPTY_PATH: SchemaPath = new Set();

/** The path one level deeper. */
export function enter(path: SchemaPath, schema: object): SchemaPath {
  return new Set(path).add(schema);
}

/**
 * `JSON.stringify` for anything that contains schemas. Where a schema repeats
 * inside itself it is written as `{}`, the schema that accepts anything.
 */
export function stringifySchema(value: unknown, space?: number): string {
  const copy = (node: unknown, path: SchemaPath): unknown => {
    if (typeof node !== "object" || node === null) return node;
    if ("toJSON" in node) return node;
    if (path.has(node)) return {};
    const inside = enter(path, node);
    if (Array.isArray(node)) return node.map((item) => copy(item, inside));
    return Object.fromEntries(
      Object.entries(node).map(([key, item]) => [key, copy(item, inside)]),
    );
  };
  return JSON.stringify(copy(value, EMPTY_PATH), null, space);
}

/**
 * The values of a schema's `enum`, or `undefined` when it has none that can be
 * written as literals. Some specs put a list or an object inside an enum, which
 * is nearly always a mistake, so callers fall back to the schema's `type`.
 */
export function scalarEnum(
  schema: JsonSchemaObject,
): readonly (string | number | boolean | null)[] | undefined {
  const values: unknown = schema.enum;
  if (!Array.isArray(values) || values.length === 0) return undefined;
  const isScalar = (value: unknown): boolean =>
    value === null || ["string", "number", "boolean"].includes(typeof value);
  return values.every(isScalar) ? values : undefined;
}

/** The first type of a schema that is not `null`. */
export function primaryType(schema: JsonSchemaObject): string | undefined {
  const { type } = schema;
  const first: unknown = Array.isArray(type)
    ? (type.find((t) => t !== "null") ?? type[0])
    : type;
  if (typeof first === "string") return first;
  return schema.properties ? "object" : undefined;
}

/**
 * Whether a value fits a schema's enum, types and required properties. This is
 * what the generated Zod shape checks, so a value that fits is accepted by the
 * server. Limits such as `minimum` and `pattern` are not checked.
 */
export function fitsSchema(
  value: unknown,
  schema: JsonSchema,
  path: SchemaPath = EMPTY_PATH,
): boolean {
  if (typeof schema === "boolean") return schema;
  if (path.has(schema)) return true;
  const inside = enter(path, schema);
  const fits = (item: unknown, inner: unknown): boolean =>
    fitsSchema(item, inner as JsonSchema, inside);

  const values = scalarEnum(schema);
  if (values) return (values as readonly unknown[]).includes(value);

  const { allOf, oneOf, anyOf } = schema;
  if (Array.isArray(allOf) && !allOf.every((s) => fits(value, s))) return false;
  if (Array.isArray(oneOf) && !oneOf.some((s) => fits(value, s))) return false;
  if (Array.isArray(anyOf) && !anyOf.some((s) => fits(value, s))) return false;

  switch (primaryType(schema)) {
    case "string":
    case "boolean":
      return typeof value === primaryType(schema);
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "null":
      return value === null;
    case "array":
      return (
        Array.isArray(value) &&
        (schema.items === undefined ||
          value.every((item) => fits(item, schema.items)))
      );
    case "object": {
      if (!isPlainObject(value)) return false;
      const properties = (schema.properties ?? {}) as Record<string, unknown>;
      const required = Array.isArray(schema.required) ? schema.required : [];
      return (
        required.every((key) => value[key as string] !== undefined) &&
        (schema.additionalProperties !== false ||
          Array.isArray(allOf) ||
          Object.keys(value).every((key) => key in properties)) &&
        Object.entries(properties).every(
          ([key, inner]) => value[key] === undefined || fits(value[key], inner),
        )
      );
    }
    default:
      return true;
  }
}

/** Whether a value is a `{}`-style object: not a list, a Date or null. */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value) as null)
  );
}

/** Whether a body field holds a file (raw bytes) and not text. */
export function isFileSchema(schema: unknown): boolean {
  if (typeof schema !== "object" || schema === null) return false;
  const s = schema as JsonSchemaObject;
  if ((primaryType(s) ?? "string") !== "string") return false;
  return (
    s.format === "binary" ||
    // OpenAPI 3.1 describes a file by its media type alone.
    (typeof s.contentMediaType === "string" &&
      s.contentEncoding === undefined &&
      !/^(text\/|[^/]+\/([^;]+\+)?json\b)/i.test(s.contentMediaType))
  );
}

/**
 * An object schema with its `allOf` branches folded in, or `undefined` when a
 * branch is not a plain object. `additionalProperties: false` is dropped in the
 * process: next to `allOf` it would forbid the fields of the other branches,
 * which no spec means.
 */
export function mergeAllOf(
  schema: JsonSchemaObject,
  path: SchemaPath = EMPTY_PATH,
): JsonSchemaObject | undefined {
  const { allOf, additionalProperties, ...own } = schema;
  const type = primaryType(own);
  if (type !== undefined && type !== "object") return undefined;
  if (own.oneOf || own.anyOf || own.enum) return undefined;
  if (!Array.isArray(allOf)) return schema;

  const inside = enter(path, schema);
  const properties: Record<string, unknown> = {};
  const required = new Set<unknown>();
  for (const part of [...(allOf as JsonSchema[]), own]) {
    if (typeof part === "boolean" || inside.has(part)) continue;
    const merged = mergeAllOf(part, inside);
    if (!merged) return undefined;
    Object.assign(properties, merged.properties);
    if (Array.isArray(merged.required)) {
      merged.required.forEach((name) => required.add(name));
    }
  }
  return {
    ...own,
    type: "object",
    properties,
    required: [...required],
    ...(additionalProperties ? { additionalProperties } : {}),
  };
}

/** The properties of an object schema, including those from `allOf`. */
export function allProperties(schema: unknown): Record<string, unknown> {
  if (typeof schema !== "object" || schema === null) return {};
  const object = schema as JsonSchemaObject;
  return (
    ((mergeAllOf(object) ?? object).properties as Record<string, unknown>) ?? {}
  );
}
