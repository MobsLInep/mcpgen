/**
 * @fileoverview Helpers for walking JSON Schemas taken from a dereferenced spec.
 *
 * Dereferencing turns a schema that refers to itself into a real object cycle,
 * so every recursive walk has to remember which schemas it is currently inside.
 */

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
