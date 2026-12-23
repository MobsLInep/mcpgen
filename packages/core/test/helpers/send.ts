/**
 * Generate a server, build it, start it, call its tools, and return the raw
 * requests it sent. The recorder accepts anything, so tests compare against
 * literal requests and not against mcpgen's own idea of a correct one.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateProject, writeProject } from "../../src/generate/engine.js";
import { openApiSource } from "../../src/parsers/openapi.js";
import { OfflineToolchain } from "./offline-toolchain.js";

export interface SentRequest {
  /** `METHOD /path?query`, still percent-encoded. */
  readonly line: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  readonly bytes: Buffer;
}

export interface Call {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly env?: Record<string, string>;
}

/** Wrap `paths` in a minimal document. */
export function document(paths: unknown, rest: object = {}): object {
  return {
    openapi: "3.0.3",
    info: { title: "Wire", version: "1.0.0" },
    servers: [{ url: "https://api.example.com" }],
    paths,
    ...rest,
  };
}

/** One operation at `/<id>`. */
export function operation(id: string, op: object, method = "get"): object {
  return {
    [`/${id}`]: {
      [method]: {
        operationId: id,
        responses: { "200": { description: "ok" } },
        ...op,
      },
    },
  };
}

/** Make the calls in order, and return the request (or error) of each. */
export async function send(
  spec: object,
  calls: readonly Call[],
  env: Record<string, string> = {},
): Promise<(SentRequest | { error: string })[]> {
  const received: SentRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const bytes = Buffer.concat(chunks);
      received.push({
        line: `${req.method} ${req.url}`,
        headers: req.headers,
        body: bytes.toString(),
        bytes,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const dir = mkdtempSync(join(tmpdir(), "mcpgen-send-"));
  try {
    const result = await openApiSource({ data: spec }).parse();
    writeProject(await generateProject(result), dir);
    const toolchain = new OfflineToolchain();
    await toolchain.install(dir);
    const build = await toolchain.build(dir);
    if (!build.ok) throw new Error(build.output);
    const outcome = await toolchain.runDriver(dir, {
      serverEntry: "dist/server.js",
      env: {
        MCPGEN_TRANSPORT: "stdio",
        MCPGEN_API_BASE_URL: `http://127.0.0.1:${port}`,
        ...env,
      },
      calls,
    });
    if (!outcome.bootOk) throw new Error(outcome.output);
    return outcome.toolResults.map((r) =>
      r.ok ? received.shift()! : { error: r.message ?? "" },
    );
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
