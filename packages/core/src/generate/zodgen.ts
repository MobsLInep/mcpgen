/**
 * @fileoverview Deterministic JSON Schema → Zod source generation.
 *
 * Used to build the input-schema raw shape for the deterministic fallback
 * synthesizer (and to give the LLM a sane baseline). Emits Zod *source text*,
 * not Zod objects, because the output is written into generated `.ts` files.
 * The mapping is intentionally conservative — anything it can't model becomes
 * `z.unknown()` rather than guessing.
 */
import type { JsonSchema, JsonSchemaObject } from "../ir.js";
import {
  EMPTY_PATH,
  type SchemaPath,
  enter,
  isFileSchema,
  mergeAllOf,
  scalarEnum,
} from "../schema.js";

/** Escape a string for embedding in a double-quoted TS literal. */
function quote(text: string): string {
  return JSON.stringify(text);
}

function isObjectSchema(schema: JsonSchema): schema is JsonSchemaObject {
  return typeof schema === "object" && schema !== null;
}

/** Options for {@link jsonSchemaToZod}. */
export interface ZodOptions {
  /** Accept `{ filename, content, encoding }` for `format: binary` strings. */
  readonly files?: boolean;
}

/** A file argument: matches `FileInput` in the generated `runtime.ts`. */
const FILE_SHAPE =
  "z.union([z.string(), z.object({ filename: z.string().optional(), content: z.string(), " +
  'encoding: z.enum(["utf8", "base64"]).optional() })])' +
  `.describe(${quote('A file: its text, or { filename, content, encoding } with encoding "base64" for binary data.')})`;

/**
 * Convert a JSON Schema fragment to a Zod expression (as source text). Does not
 * append `.optional()` — the caller decides optionality from the `required`
 * list of the enclosing object. `path` holds the schemas being converted, so one
 * that contains itself becomes `z.unknown()` where it repeats.
 */
export function jsonSchemaToZod(
  schema: JsonSchema,
  path: SchemaPath = EMPTY_PATH,
  options: ZodOptions = {},
): string {
  if (!isObjectSchema(schema)) {
    // `true`/`false` whole-schema — accept anything.
    return "z.unknown()";
  }
  if (path.has(schema)) return "z.unknown()";
  const inside = enter(path, schema);
  if (options.files && isFileSchema(schema)) return FILE_SHAPE;

  const enumValues = scalarEnum(schema);
  if (enumValues) {
    if (enumValues.every((v) => typeof v === "string")) {
      return `z.enum([${enumValues.map((v) => quote(v as string)).join(", ")}])`;
    }
    // Mixed/literal enum — fall back to a union of literals.
    const literals = enumValues.map((v) => `z.literal(${JSON.stringify(v)})`);
    return literals.length === 1
      ? literals[0]!
      : `z.union([${literals.join(", ")}])`;
  }

  const type = schema.type;
  const resolved = Array.isArray(type) ? type.find((t) => t !== "null") : type;

  switch (resolved) {
    case "string":
      return "z.string()";
    case "integer":
      return "z.number().int()";
    case "number":
      return "z.number()";
    case "boolean":
      return "z.boolean()";
    case "array": {
      const items = schema.items as JsonSchema | undefined;
      const inner = items
        ? jsonSchemaToZod(items, inside, options)
        : "z.unknown()";
      return `z.array(${inner})`;
    }
    case "object":
      return objectSchemaToZod(schema, inside, options);
    default:
      // No usable `type`: if it has properties, treat as object; else unknown.
      return schema.properties
        ? objectSchemaToZod(schema, inside, options)
        : "z.unknown()";
  }
}

/** Convert an object schema to a `z.object({...})` (or `z.record`) expression. */
function objectSchemaToZod(
  declared: JsonSchemaObject,
  inside: SchemaPath,
  options: ZodOptions,
): string {
  const schema = mergeAllOf(declared) ?? declared;
  const properties = schema.properties as
    | Record<string, JsonSchema>
    | undefined;
  if (!properties || Object.keys(properties).length === 0) {
    return "z.record(z.string(), z.unknown())";
  }
  const required = new Set(
    Array.isArray(schema.required) ? (schema.required as string[]) : [],
  );
  const entries = Object.entries(properties).map(([key, propSchema]) => {
    let expr = jsonSchemaToZod(propSchema, inside, options);
    const description = isObjectSchema(propSchema)
      ? (propSchema.description as string | undefined)
      : undefined;
    if (description) expr += `.describe(${quote(description)})`;
    if (!required.has(key)) expr += ".optional()";
    return `    ${propertyKey(key)}: ${expr},`;
  });
  // Zod drops properties it does not know. JSON Schema allows them unless the
  // schema says otherwise, and dropping them would change the request.
  // Next to `oneOf` or `anyOf`, "no others" would also forbid their fields.
  const closed =
    schema.additionalProperties === false && !schema.oneOf && !schema.anyOf;
  const extra = closed ? "" : ".passthrough()";
  return `z.object({\n${entries.join("\n")}\n  })${extra}`;
}

/** Emit a safe object-literal key (bare identifier or quoted string). */
export function propertyKey(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : quote(name);
}
