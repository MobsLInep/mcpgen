/**
 * @fileoverview Stage (b) — per-tool synthesis.
 *
 * For each planned tool we need two pieces of generated source: the Zod input
 * shape (the object literal passed to `registerTool`, which validates input)
 * and the handler body (the statements that call the upstream operation through
 * the safe `ctx.http` client and return an MCP result).
 *
 * The primary path asks Claude for both, validates the JSON with Zod, and
 * retries once. To keep generation robust and always-compilable, a fully
 * deterministic {@link fallbackSynthesize} derives both directly from the IR;
 * it is used when no LLM is available or when the model output stays invalid.
 */
import { z } from "zod";
import {
  type ParameterCandidate,
  type ToolCandidate,
  argKey,
  carriesFiles,
} from "../ir.js";
import { allProperties, isFileSchema, stringifySchema } from "../schema.js";
import type { LlmClient, LlmMessage } from "./llm.js";
import { extractJson } from "./plan.js";
import type { PlannedTool } from "./plan.js";
import { jsonSchemaToZod, propertyKey } from "./zodgen.js";

/** Generated source for one tool. */
export interface ToolCode {
  /** Zod raw-shape object literal, e.g. `{ limit: z.number().int().optional() }`. */
  readonly inputShape: string;
  /** Handler statements (must `return` an MCP result, using `ctx.http`). */
  readonly handlerBody: string;
  /** Whether this came from the deterministic fallback rather than the LLM. */
  readonly fallback: boolean;
}

const ToolCodeJsonSchema = z.object({
  inputShape: z.string().min(1),
  handlerBody: z.string().min(1),
});

const SYSTEM = `You are mcpgen's synthesis stage. For ONE tool, produce the TypeScript source for its Zod input shape and its handler body.

Respond with ONLY a single JSON object (no prose, no markdown fences):
  { "inputShape": string, "handlerBody": string }

Contract:
- "inputShape" is an OBJECT LITERAL that is a Zod raw shape — the value assigned in \`const inputSchema = <inputShape>;\` and passed to MCP \`registerTool\`. Example: { limit: z.number().int().optional(), tags: z.array(z.string()).optional() }. It MUST start with "{" and end with "}". Use only the \`z\` import. For no parameters use {}.
- "handlerBody" is the body of \`async function handler(args, ctx): Promise<ToolResult>\`. It MUST call the upstream operation through \`ctx.http.request({...})\` and MUST \`return\` an object of the form { content: [{ type: "text", text: ... }], isError?: boolean }.
- NEVER build URLs, forms or cookies yourself. ctx.http.request takes these fields and encodes them safely:
  - method, path (with {name} placeholders), pathParams, query, headers, cookies: pass argument values as they are. Do not wrap them in String() or JSON.stringify(); undefined values are left out.
  - layouts: how lists and objects are written, per place and parameter, e.g. { query: { ids: { style: "form", explode: false } } }.
  - body, contentType (default application/json), bodyFields: marks file fields and per-field formats of a form or multipart body.
- The user message contains a handler body derived from the API spec. Its request fields are correct: keep every one of them.
- Read inputs from \`args\` (already validated against inputSchema). Do not re-validate.
- Keep every argument name exactly as listed. Where a parameter is "sent as" another name, read the argument under its listed name and send it under the other.`;

/** The `bodyFields` of a form or multipart body, keeping only what is needed. */
function bodyFields(param: ParameterCandidate): Record<string, object> {
  if (
    !/^(multipart\/|application\/x-www-form)/i.test(param.contentType ?? "")
  ) {
    return {};
  }
  const isUpload = /^multipart\//i.test(param.contentType ?? "");
  const entries = Object.entries(allProperties(param.schema)).map(
    ([name, schema]) => {
      const { items } = Object(schema) as { items?: unknown };
      const file = isUpload && (isFileSchema(schema) || isFileSchema(items));
      // `encoding` may list several types or a range; a part has exactly one.
      const type = param.encoding?.[name]?.contentType?.split(",")[0]?.trim();
      const contentType = isUpload && !type?.includes("*") ? type : undefined;
      const { style, explode } = (!isUpload && param.encoding?.[name]) || {};
      const field = { file: file || undefined, contentType, style, explode };
      return [name, JSON.parse(JSON.stringify(field)) as object] as const;
    },
  );
  return Object.fromEntries(
    entries.filter(([, field]) => Object.keys(field).length > 0),
  );
}

/** The `layouts` of a request, keeping only what differs from the defaults. */
function layouts(
  parameters: readonly ParameterCandidate[],
): Record<string, Record<string, object>> {
  // Names come from the spec, so collect them in a Map: a name such as
  // `__proto__` would change an object instead of being stored in it.
  const places = new Map<string, [string, object][]>();
  for (const { name, location, style, explode, contentType } of parameters) {
    if (location === "body") continue;
    const layout = contentType
      ? { style: "content" }
      : {
          ...(style === undefined ? {} : { style }),
          ...(explode === undefined ? {} : { explode }),
        };
    if (Object.keys(layout).length > 0) {
      places.set(location, [...(places.get(location) ?? []), [name, layout]]);
    }
  }
  return Object.fromEntries(
    [...places].map(([place, list]) => [place, Object.fromEntries(list)]),
  );
}

/** Map a parameter's JSON Schema to a raw-shape entry (`key: zodExpr`). */
function shapeEntry(param: ParameterCandidate): string {
  const files = carriesFiles(param);
  let expr = jsonSchemaToZod(param.schema, undefined, { files });
  if (param.description) {
    expr += `.describe(${JSON.stringify(param.description)})`;
  }
  if (!param.required) expr += ".optional()";
  return `${propertyKey(argKey(param))}: ${expr}`;
}

/** Build the deterministic Zod raw-shape literal for a candidate. */
export function buildInputShape(candidate: ToolCandidate): string {
  if (candidate.parameters.length === 0) return "{}";
  const entries = candidate.parameters.map((p) => `  ${shapeEntry(p)},`);
  return `{\n${entries.join("\n")}\n}`;
}

/** The expression that reads a parameter from `args`. */
function argRef(param: ParameterCandidate): string {
  const name = argKey(param);
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
    ? `args.${name}`
    : `args[${JSON.stringify(name)}]`;
}

/** Build the deterministic handler body for a candidate. */
export function buildHandlerBody(candidate: ToolCandidate): string {
  const op = candidate.operation;
  const lines: string[] = [];

  if (op.protocol === "http") {
    const byLocation = (loc: string) =>
      candidate.parameters.filter((p) => p.location === loc);
    const pathParams = byLocation("path");
    const queryParams = [...byLocation("query"), ...byLocation("arg")];
    const headerParams = byLocation("header");
    const cookieParams = byLocation("cookie");
    const bodyParam = candidate.parameters.find((p) => p.location === "body");

    lines.push("  const res = await ctx.http.request({");
    lines.push(`    method: ${JSON.stringify(op.method)},`);
    // Code sources write parameters as `:name`; the client fills in `{name}`.
    const path = op.path.replace(/:(\w+)/g, (slot, name: string) =>
      pathParams.some((p) => p.name === name) ? `{${name}}` : slot,
    );
    lines.push(`    path: ${JSON.stringify(path)},`);
    if (pathParams.length > 0) {
      const entries = pathParams
        .map((p) => `${propertyKey(p.name)}: ${argRef(p)}`)
        .join(", ");
      lines.push(`    pathParams: { ${entries} },`);
    }
    if (queryParams.length > 0) {
      const entries = queryParams
        .map((p) => `${propertyKey(p.name)}: ${argRef(p)}`)
        .join(", ");
      lines.push(`    query: { ${entries} },`);
    }
    if (headerParams.length > 0) {
      const entries = headerParams
        .map((p) => `${propertyKey(p.name)}: ${argRef(p)}`)
        .join(", ");
      lines.push(`    headers: { ${entries} },`);
    }
    if (cookieParams.length > 0) {
      const entries = cookieParams
        .map((p) => `${propertyKey(p.name)}: ${argRef(p)}`)
        .join(", ");
      lines.push(`    cookies: { ${entries} },`);
    }
    const special = layouts(candidate.parameters);
    if (Object.keys(special).length > 0) {
      lines.push(`    layouts: ${JSON.stringify(special)},`);
    }
    if (bodyParam) {
      lines.push(`    body: ${argRef(bodyParam)},`);
      if (bodyParam.contentType) {
        lines.push(
          `    contentType: ${JSON.stringify(bodyParam.contentType)},`,
        );
      }
      const fields = bodyFields(bodyParam);
      if (Object.keys(fields).length > 0) {
        lines.push(`    bodyFields: ${JSON.stringify(fields)},`);
      }
    }
    lines.push("  });");
  } else {
    // GraphQL: best-effort POST of the operation as a query with variables.
    const varEntries = candidate.parameters
      .map((p) => `${propertyKey(p.name)}: ${argRef(p)}`)
      .join(", ");
    lines.push("  // GraphQL operation — review this query before deploying.");
    lines.push("  const res = await ctx.http.request({");
    lines.push('    method: "POST",');
    lines.push('    path: "",');
    lines.push("    body: {");
    lines.push(
      `      query: ${JSON.stringify(`${op.operation} { ${op.field} }`)},`,
    );
    lines.push(`      variables: { ${varEntries} },`);
    lines.push("    },");
    lines.push("  });");
  }

  lines.push("  return {");
  lines.push(
    '    content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }],',
  );
  lines.push("    isError: res.status >= 400,");
  lines.push("  };");
  return lines.join("\n");
}

/** Produce tool code deterministically from the IR (no LLM). */
export function fallbackSynthesize(candidate: ToolCandidate): ToolCode {
  return {
    inputShape: buildInputShape(candidate),
    handlerBody: buildHandlerBody(candidate),
    fallback: true,
  };
}

/** Validate raw model text into {@link ToolCode}; throws on malformed output. */
function parseToolCode(text: string): ToolCode {
  const json = JSON.parse(extractJson(text));
  const parsed = ToolCodeJsonSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "schema mismatch");
  }
  const inputShape = parsed.data.inputShape.trim();
  const handlerBody = parsed.data.handlerBody;
  if (!inputShape.startsWith("{") || !inputShape.endsWith("}")) {
    throw new Error("inputShape is not an object literal");
  }
  if (!/\breturn\b/.test(handlerBody) || !handlerBody.includes("ctx.http")) {
    throw new Error("handlerBody must call ctx.http and return a result");
  }
  return { inputShape, handlerBody, fallback: false };
}

/** Build the synthesis prompt for one planned tool. */
function synthUserMessage(
  candidate: ToolCandidate,
  planned: PlannedTool,
): string {
  const op =
    candidate.operation.protocol === "http"
      ? `${candidate.operation.method} ${candidate.operation.path}`
      : `${candidate.operation.operation}:${candidate.operation.field}`;
  return [
    `Tool name: ${planned.toolName}`,
    `Title: ${planned.title}`,
    `Description: ${planned.description}`,
    `Upstream operation: ${op}`,
    "",
    "Parameters (argument name, location, required, JSON Schema):",
    ...candidate.parameters.map(
      (p) =>
        `- ${argKey(p)} [${p.location}${p.argName ? `, sent as ${JSON.stringify(p.name)}` : ""}] ${p.required ? "required" : "optional"}: ${stringifySchema(
          p.schema,
        )}`,
    ),
    "",
    `Suggested Zod input shape (you may refine it): ${buildInputShape(candidate)}`,
    "",
    "Handler body derived from the API spec (keep its request fields):",
    buildHandlerBody(candidate),
  ].join("\n");
}

/**
 * Synthesize one tool's code. Tries the LLM (validated, one retry); on any
 * failure — including no client — returns the deterministic fallback so
 * generation never hard-fails.
 */
export async function synthesizeTool(
  client: LlmClient | undefined,
  candidate: ToolCandidate,
  planned: PlannedTool,
): Promise<ToolCode> {
  if (!client) return fallbackSynthesize(candidate);

  const baseMessage = synthUserMessage(candidate, planned);
  const attempt = async (messages: LlmMessage[]): Promise<ToolCode> => {
    const response = await client.complete({
      tag: `tool.${candidate.name}`,
      system: SYSTEM,
      maxTokens: 4096,
      messages,
    });
    return parseToolCode(response.text);
  };

  try {
    return await attempt([{ role: "user", content: baseMessage }]);
  } catch {
    try {
      return await attempt([
        { role: "user", content: baseMessage },
        {
          role: "user",
          content:
            "Your previous response was invalid. Respond again with ONLY the corrected JSON object matching the contract.",
        },
      ]);
    } catch {
      return fallbackSynthesize(candidate);
    }
  }
}
