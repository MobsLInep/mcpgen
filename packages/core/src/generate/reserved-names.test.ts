/** `src/tools/index.ts` lists the tools, so no tool can use that file. */
import { describe, expect, it } from "vitest";
import { document, operation, send } from "../../test/helpers/send.js";

describe("an operation called index", () => {
  it("does not overwrite the list of tools", async () => {
    const spec = document({
      ...operation("index", {}),
      ...operation("other", {}),
    });
    const sent = await send(spec, [
      { tool: "index_2", args: {} },
      { tool: "other", args: {} },
    ]);
    expect(sent).toMatchObject([
      { line: "GET /index" },
      { line: "GET /other" },
    ]);
  });
});
