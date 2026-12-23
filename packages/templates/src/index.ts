/**
 * @fileoverview The mcpgen template registry and renderer.
 *
 * Templates for the generated MCP server live as real files under
 * `packages/templates/files/*.tmpl` so they are diffable and testable on their
 * own. They are intentionally NOT TypeScript-compiled here (the `.tmpl`
 * extension keeps them out of `tsc`/ESLint); `packages/core` reads and renders
 * them when assembling a project.
 *
 * Rendering is a deliberately tiny `{{TOKEN:context}}` substitution — no logic
 * lives in templates, keeping all generation decisions in `core`. The context
 * says what kind of place the token is in, and the renderer escapes for it.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type TemplateValue, fillSlots } from "./escape.js";

export { escapeFor, rawCode, RawCode } from "./escape.js";
export type { EscapeContext, TemplateValue } from "./escape.js";

/** Describes a single MCP server code template. */
export interface TemplateDescriptor {
  /** Template file name, e.g. "server.ts.tmpl". */
  id: string;
  /** Human-readable summary of what the template produces. */
  description: string;
}

/**
 * Registered templates. Each `id` is a file under {@link templatesDir}.
 */
export const templates: TemplateDescriptor[] = [
  { id: "package.json.tmpl", description: "Generated server package manifest" },
  { id: "tsconfig.json.tmpl", description: "TypeScript config for the server" },
  {
    id: "server.ts.tmpl",
    description: "MCP server entry (stdio + Streamable HTTP)",
  },
  { id: "http.ts.tmpl", description: "Safe upstream HTTP client" },
  { id: "runtime.ts.tmpl", description: "Shared tool/runtime types" },
  { id: "config.ts.tmpl", description: "Environment-driven configuration" },
  { id: "tools-index.ts.tmpl", description: "Tool registry aggregator" },
  { id: "tool.ts.tmpl", description: "Per-tool module (schema + handler)" },
  { id: "env.example.tmpl", description: "Example environment file" },
  { id: "Dockerfile.tmpl", description: "Container build for the server" },
  { id: "dockerignore.tmpl", description: "Docker build-context ignore file" },
  {
    id: "docker-compose.yml.tmpl",
    description: "Compose service for the server (http transport)",
  },
  { id: "fly.toml.tmpl", description: "Fly.io deployment config" },
  { id: "render.yaml.tmpl", description: "Render Blueprint deployment config" },
  { id: "railway.json.tmpl", description: "Railway deployment config" },
  { id: "gitignore.tmpl", description: "Ignore file for generated projects" },
  { id: "README.md.tmpl", description: "Generated server README" },
  { id: "SECURITY.md.tmpl", description: "Operator security review notes" },
];

/** Absolute path to the directory holding the `.tmpl` files. */
export function templatesDir(): string {
  // Resolves to `<package root>/files` from both `src/` (tests, via the vitest
  // alias) and `dist/` (built output) — `../files` is correct in both cases.
  return fileURLToPath(new URL("../files", import.meta.url));
}

/** Read the raw contents of a template by id (file name). */
export function loadTemplate(id: string): string {
  return readFileSync(`${templatesDir()}/${id}`, "utf8");
}

/**
 * Render a template, escaping every value for the place it goes into. See
 * `escape.ts` for the contexts a `{{KEY:context}}` slot can name.
 */
export function renderTemplate(
  id: string,
  vars: Readonly<Record<string, TemplateValue>>,
): string {
  return fillSlots(loadTemplate(id), vars);
}

/** Render an in-memory template string (same rules as {@link renderTemplate}). */
export function renderString(
  template: string,
  vars: Readonly<Record<string, TemplateValue>>,
): string {
  return fillSlots(template, vars);
}
