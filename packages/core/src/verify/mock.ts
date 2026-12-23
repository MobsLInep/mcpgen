/**
 * @fileoverview The pluggable mock-upstream layer.
 *
 * During the smoke-call stage the generated server makes real HTTP calls to its
 * configured base URL. To keep verification hermetic — we never hit a real
 * third-party API — the verifier points the server at a tiny local mock instead
 * (via `MCPGEN_API_BASE_URL`). The default {@link openApiExampleMock} derives
 * canned responses from the IR's output schemas and checks every request against
 * the spec, but the whole layer is behind the {@link MockUpstreamFactory} type so
 * a caller can swap in any mock.
 */
import { createServer } from "node:http";
import type { ParseResult } from "../ir.js";
import type { Plan } from "../generate/plan.js";
import {
  type ActualRequest,
  type ExpectedRequest,
  compareRequest,
  expectedRequest,
  showPath,
} from "./expected-request.js";
import { sampleFromSchema } from "./sample.js";
import type { DriverCall, DriverOutcome } from "./toolchain.js";

/** A tool call whose request to the API was wrong. */
export interface RequestProblem {
  readonly tool: string;
  /** What was expected and what arrived. */
  readonly message: string;
}

/** A running mock upstream the generated server can call. */
export interface UpstreamMock {
  /** Base URL to set as `MCPGEN_API_BASE_URL` for the server under test. */
  readonly url: string;
  /** Shut the mock down. */
  close(): Promise<void>;
  /**
   * The tool calls whose requests did not match the spec, judged after the
   * driver has run. A mock that does not check requests can leave this out.
   */
  problems?(outcome: DriverOutcome): Promise<readonly RequestProblem[]>;
}

/** Something that can be started to yield an {@link UpstreamMock}. */
export interface MockUpstream {
  start(): Promise<UpstreamMock>;
}

/**
 * Builds a {@link MockUpstream} for a generated project. Pluggable so callers can
 * substitute a recording proxy, a contract mock, etc. — the verifier only needs
 * `start()`/`close()`.
 */
export type MockUpstreamFactory = (
  result: ParseResult,
  plan: Plan,
  /** The calls the driver will make, in order. */
  calls?: readonly DriverCall[],
) => MockUpstream;

/** A single matchable upstream route with its canned response. */
interface Route {
  readonly method: string;
  /** Path template, such as `/pets/{petId}`. */
  readonly template: string;
  readonly status: number;
  readonly body: unknown;
}

/** Whether one path segment fits its template, such as `{id}` or `{a}.json`. */
function segmentMatches(template: string, segment: string): boolean {
  // Splitting on a parameter leaves the fixed text around it.
  const [first = "", ...rest] = template.split(/\{[^{}]*\}/);
  if (rest.length === 0) return segment === first;
  if (!segment.startsWith(first)) return false;
  const last = rest.pop()!;
  let position = first.length;
  for (const text of rest) {
    // Every parameter takes at least one character.
    const found = segment.indexOf(text, position + 1);
    if (found === -1) return false;
    position = found + text.length;
  }
  return segment.endsWith(last) && segment.length - last.length > position;
}

/** Whether a concrete path fits a path template (`/pets/{petId}`). */
function pathMatches(template: string, path: string): boolean {
  const wanted = template.split("/");
  const actual = path.replace(/\/$/, "").split("/");
  return (
    wanted.length === actual.length &&
    wanted.every((segment, i) => segmentMatches(segment, actual[i]!))
  );
}

/** Conventional success status for a method (DELETE → 204 No Content). */
function statusForMethod(method: string): number {
  switch (method) {
    case "POST":
      return 201;
    case "DELETE":
      return 204;
    default:
      return 200;
  }
}

/** A smoke call and the request it should send. */
interface PendingCall {
  readonly index: number;
  readonly tool: string;
  readonly expected: ExpectedRequest;
}

/** Pair the smoke calls with the requests they should send. */
function pendingCalls(
  result: ParseResult,
  plan: Plan,
  calls: readonly DriverCall[],
): PendingCall[] {
  const sourceNames = new Map(
    plan.tools.map((t) => [t.toolName, t.sourceName]),
  );
  return calls.flatMap((call, index) => {
    const candidate = result.tools.find(
      (t) => t.name === sourceNames.get(call.tool),
    );
    if (candidate?.operation.protocol !== "http") return [];
    const expected = expectedRequest(candidate, call.args);
    return [{ index, tool: call.tool, expected }];
  });
}

/** Names of credentials the client may add to the query string or cookies. */
function credentialNames(result: ParseResult): Set<string> {
  return new Set(
    result.tools.flatMap((t) =>
      t.auth.flatMap((a) => (a.name ? [a.name] : [])),
    ),
  );
}

/**
 * Match what arrived to what the calls should have sent. A request that equals
 * an expected one settles that call. Whatever is left over on both sides is
 * paired up and reported as a difference.
 */
async function findProblems(
  pending: readonly PendingCall[],
  received: readonly ActualRequest[],
  credentials: ReadonlySet<string>,
  outcome: DriverOutcome,
): Promise<RequestProblem[]> {
  const open = [...pending];
  const strays: ActualRequest[] = [];
  for (const request of received) {
    let settled = -1;
    for (const [i, { expected }] of open.entries()) {
      if (expected.method !== request.method) continue;
      if ((await compareRequest(expected, request, credentials)).length === 0) {
        settled = i;
        break;
      }
    }
    if (settled >= 0) open.splice(settled, 1);
    else strays.push(request);
  }

  const problems: RequestProblem[] = [];
  for (const request of strays) {
    // The most likely call behind this request is the one it differs least from.
    let closest: { index: number; differences: string[] } | undefined;
    for (const [index, { expected }] of open.entries()) {
      const differences = await compareRequest(expected, request, credentials);
      // Another tool's path says more than any other difference.
      if (differences.some((d) => d.startsWith("path:"))) {
        differences.push("", "", "");
      }
      if (!closest || differences.length < closest.differences.length) {
        closest = { index, differences };
      }
    }
    const where = `${request.method} ${request.url}`;
    if (!closest) {
      problems.push({
        tool: pending[0]?.tool ?? "",
        message: `unexpected request ${where}`,
      });
      continue;
    }
    const [call] = open.splice(closest.index, 1);
    problems.push({
      tool: call!.tool,
      message: `wrong request ${where}: ${closest.differences.filter(Boolean).join("; ")}`,
    });
  }

  // A call that failed on its own is already reported, and a fake toolchain
  // never reaches the mock.
  if (outcome.reachesUpstream) {
    for (const { index, tool, expected } of open) {
      if (outcome.toolResults[index]?.ok === false) continue;
      problems.push({
        tool,
        message: `expected ${expected.method} ${showPath(expected)}, but no request arrived`,
      });
    }
  }
  return problems;
}

/**
 * The default mock: for every HTTP tool in the IR it registers a route whose
 * response body is sampled from the operation's output schema (an
 * OpenAPI-example-shaped value), returned with a conventional success status.
 *
 * It is strict about requests. Each one is compared with what the spec says the
 * tool call should send, and {@link UpstreamMock.problems} reports the
 * differences. The response stays the same either way (an unknown path still gets
 * a benign `200 { "mock": true }`), so a handler that swallows an error status
 * cannot hide a wrong request.
 */
export const openApiExampleMock: MockUpstreamFactory = (
  result,
  plan,
  calls = [],
) => ({
  async start(): Promise<UpstreamMock> {
    const pending = pendingCalls(result, plan, calls);
    const received: ActualRequest[] = [];
    const routes: Route[] = [];
    for (const tool of result.tools) {
      if (tool.operation.protocol !== "http") continue;
      routes.push({
        method: tool.operation.method,
        template: tool.operation.path.replace(/\/$/, ""),
        status: statusForMethod(tool.operation.method),
        body: tool.outputSchema
          ? sampleFromSchema(tool.outputSchema, { includeOptional: true })
          : { ok: true },
      });
    }

    // Node allows 16 KB of headers by default, which is less than some APIs put
    // in the query string.
    const server = createServer(
      { maxHeaderSize: 16 * 1024 * 1024 },
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const url = req.url ?? "/";
          const path = url.split("?")[0]!;
          const method = req.method ?? "GET";
          received.push({
            method,
            url,
            headers: req.headers,
            body: Buffer.concat(chunks),
          });
          const route = routes.find(
            (r) => r.method === method && pathMatches(r.template, path),
          );
          const status = route?.status ?? 200;
          if (status === 204) {
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(route ? route.body : { mock: true, path }));
        });
      },
    );

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;

    return {
      url: `http://127.0.0.1:${port}`,
      problems: (outcome) =>
        findProblems(pending, received, credentialNames(result), outcome),
      close: () =>
        new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve())),
        ),
    };
  },
});
