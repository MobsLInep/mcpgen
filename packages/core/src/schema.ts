/**
 * @fileoverview Helpers for walking JSON Schemas taken from a dereferenced spec.
 *
 * Dereferencing turns a schema that refers to itself into a real object cycle,
 * so every recursive walk has to remember which schemas it is currently inside.
 */

import type { JsonSchemaObject } from "./ir.js";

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
