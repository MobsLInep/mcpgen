/**
 * The real toolchain without the network: `install` links the dependencies of
 * the private `@mcpgen/test-runtime` package instead of running `npm install`.
 * Build and boot are the real thing, so tests can compile a generated server,
 * start it, and call its tools.
 */
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NodeToolchain,
  type InstallOutcome,
} from "../../src/verify/toolchain.js";

const runtimeModules = fileURLToPath(
  new URL("../../../test-runtime/node_modules", import.meta.url),
);

export class OfflineToolchain extends NodeToolchain {
  override install(dir: string): Promise<InstallOutcome> {
    symlinkSync(runtimeModules, join(dir, "node_modules"), "dir");
    return Promise.resolve({ ok: true, output: "linked test-runtime" });
  }
}
