# Incidents

The bugs found in mcpgen 0.1.0 and fixed in 0.1.1, and those found since. The audit ran mcpgen on 40
random real OpenAPI specs on 23 December 2026. "Strict mock" is the check added
in this release: it compares every request with what the spec describes.

Tests are in `packages/core/src/generate/` unless a path is given.

## 1. Code in an API path ran on the user's machine

- **What broke:** Generating from a hostile spec could run the spec's code, and mcpgen still reported success.
- **Found by:** The audit, with the path `/a*/console.error('BREAKOUT');/*b`.
- **Cause:** The path was pasted into a comment. `*/` ended the comment, so the rest was code, and mcpgen starts the servers it generates.
- **Fix:** Every template slot names the place it is in, and the renderer escapes for it. Raw text needs an explicit marker.
- **Test:** `adversarial.test.ts` builds and starts servers from hostile specs and checks that nothing ran.

## 2. Code in the server URL or version ran too

- **What broke:** The same attack worked through the server URL. The version had the same hole.
- **Found by:** The audit. Verification hid it, because it replaces the URL: the code only ran when the user started the server.
- **Cause:** Both were pasted between quotes, so a quote in the value ended the string. The version broke `package.json` first, which masked it.
- **Fix:** The same escaping as incident 1, for all formats at once.
- **Test:** `adversarial.test.ts` also starts the server the way a user does.

## 3. A line break in the description broke the install

- **What broke:** `npm install` failed for 14 of the 40 specs.
- **Found by:** The benchmark.
- **Cause:** The API description was pasted into `package.json` as it was. JSON strings cannot contain a line break, so the file was invalid.
- **Fix:** The description is written as a proper JSON string.
- **Test:** `package-json.test.ts` parses the file for a description with line breaks, quotes and backslashes.

## 4. Schemas that contain themselves crashed mcpgen

- **What broke:** 3 specs stopped with "Maximum call stack size exceeded".
- **Found by:** The benchmark.
- **Cause:** A tree node that contains tree nodes is a loop. The code that turns schemas into Zod, and the one that makes sample values, followed it forever. `JSON.stringify` failed on the same loop in the model prompt and in `inspect --json`.
- **Fix:** Each walk remembers which schemas it is inside, and accepts anything where one repeats.
- **Test:** `recursive-schema.test.ts`.

## 5. One name in two places became one argument

- **What broke:** 3 specs did not compile. The input schema silently lost a parameter.
- **Found by:** The benchmark.
- **Cause:** A tool's arguments are one object. A path `id` and a query `id` became the same key twice.
- **Fix:** Such arguments are called `id__path` and `id__query`. The API still receives `id`. A parameter called `body` is separated from the request body in the same way.
- **Test:** `name-collision.test.ts`.

## 6. A list inside an enum did not compile

- **What broke:** The server for apacta did not build.
- **Found by:** The benchmark.
- **Cause:** The spec has a list as one of the allowed values, probably by mistake. mcpgen wrote `z.literal([...])`, but Zod literals can only be single values.
- **Fix:** When an enum contains a list or an object, mcpgen uses the type of the field instead.
- **Test:** `zodgen.test.ts`, "lists and objects inside an enum".

## 7. Wrong examples and empty specs

- **What broke:** Every test call to wyjyt failed. zenoti gave a server that could not start.
- **Found by:** The benchmark.
- **Cause:** mcpgen trusted the example in the spec, but wyjyt gives text where an object belongs. zenoti has no endpoints, and nothing checked for that.
- **Fix:** An example is only used if it fits the schema. A spec without endpoints stops with "No operations found".
- **Test:** `../verify/sample.test.ts` and `no-operations.test.ts`.

## 8. Missing headers were sent as "undefined"

- **What broke:** 310 operations in 3 specs sent the text `undefined` in optional headers.
- **Found by:** The audit. The old mock accepted any request, so verification passed.
- **Cause:** The handler wrapped each header in `String()`, and `String(undefined)` is the word "undefined". A unit test expected exactly that code.
- **Fix:** Missing headers are left out.
- **Test:** `requests-headers.test.ts` looks at the request a real generated server sends.

## 9. Forms and uploads were sent as JSON

- **What broke:** 92 operations in 13 specs could not work.
- **Found by:** The audit.
- **Cause:** mcpgen read the body's schema but forgot its format, and the client always sent JSON.
- **Fix:** The format is kept. Forms are urlencoded, uploads are multipart, and every file part has a filename, because servers such as FastAPI refuse files without one. Text, XML and raw bytes are sent unchanged.
- **Test:** `requests-body.test.ts` compares the exact bytes.

## 10. Lists were split when they should be joined

- **What broke:** 178 operations in 5 specs sent `ids=a&ids=b` where the API wants `ids=a,b`.
- **Found by:** The audit.
- **Cause:** The parser ignored `style` and `explode`, the OpenAPI settings for how a list is written.
- **Fix:** Both are kept and followed, including the pipe and space styles.
- **Test:** `requests-parameters.test.ts`, "query lists".

## 11. Objects were sent as "[object Object]"

- **What broke:** Object parameters in 4 specs lost their content.
- **Found by:** The audit.
- **Cause:** The client turned every value into text with `String()`, which gives `[object Object]` for an object.
- **Fix:** Objects are written in the declared style: `R=100&G=200` by default, or `color[R]=100` for `deepObject`. Nested values become JSON, as in FastMCP.
- **Test:** `requests-parameters.test.ts`, "query objects" and "path parameters".

## 12. Incomplete base URLs broke every call

- **What broke:** Every call to edrv failed with "Invalid URL".
- **Found by:** The audit. Verification uses its own URL, so it could not notice.
- **Cause:** The spec's server is `//api.edrv.io`, without `https:`. Other specs have only a path, or no server.
- **Fix:** mcpgen adds `https:` and picks the first complete URL. If there is none, it says so and the server asks for `MCPGEN_API_BASE_URL`.
- **Test:** `base-url.test.ts`.

## 13. Cookies were never sent

- **What broke:** A cookie parameter showed up in the tool but never reached the API. An API key in a cookie was sent as a header.
- **Found by:** Reading the code. None of the 40 specs has a cookie parameter.
- **Cause:** The handler collected path, query, header and body parameters, and forgot the fourth place.
- **Fix:** Cookies are sent, with their values encoded.
- **Test:** `requests-cookies.test.ts`.

## 14. Verification could not see a wrong request

- **What broke:** 10 of the 22 servers that passed verification could send wrong requests.
- **Found by:** The audit.
- **Cause:** The mock API answered 200 to everything, even to paths that are not in the spec.
- **Fix:** The mock works out what each call should send and reports every difference. Each tool is called twice: with only the required arguments, and with all of them. It found incidents 15 and 16.
- **Test:** `../verify/strict-mock.test.ts` sends one wrong request of each kind.

## 15. Fields disappeared from request bodies

- **What broke:** 20 operations in 3 specs lost fields that the caller had given.
- **Found by:** The strict mock.
- **Cause:** Zod removes fields it does not know. JSON Schema allows them unless it says otherwise. shipengine also keeps most fields in `allOf`, which mcpgen ignored.
- **Fix:** Unknown fields pass through unless the schema forbids them, and `allOf` is part of the object.
- **Test:** `requests-extra-fields.test.ts` and `requests-all-of.test.ts`.

## 16. GET requests with a body always failed

- **What broke:** 3 operations in 3 specs.
- **Found by:** The strict mock, because it also calls each tool with its optional arguments.
- **Cause:** `fetch` refuses to send a body with GET.
- **Fix:** Those requests go through Node's own HTTP module.
- **Test:** `requests-get-body.test.ts`.

## 17. A path argument could reach another endpoint

- **What broke:** With the id `..`, a call to `/users/{id}/posts` went to `/posts`.
- **Found by:** Testing path parameters for incident 11.
- **Cause:** Encoding does not change dots, and URL parsers treat `..` as "one level up".
- **Fix:** The client refuses `.` and `..` as a path segment.
- **Test:** `requests-parameters.test.ts`, "refuses a path value that would climb out of the path".

## 18. Files in urlencoded forms

- **What broke:** While fixing incident 9, file arguments in 2 apacta operations would have been sent as JSON text. It was never released.
- **Found by:** Sending 7,320 calls through FastMCP as well and comparing the requests.
- **Cause:** The client and the strict mock shared the same wrong idea, that any form can carry a file.
- **Fix:** File arguments are only offered where the format supports them.
- **Test:** `synthesize.test.ts`, "file arguments".

## 19. Routes found in code, and a tool called index

- **What broke:** Servers made from Express or Fastify code called `/users/:id` literally. An operation named `index` broke the build.
- **Found by:** Reading the code after incident 14.
- **Cause:** The client only fills in `{id}`, not `:id`. The tool's file replaced `src/tools/index.ts`, the list of tools.
- **Fix:** `:id` becomes `{id}`, and that tool is called `index_2`.
- **Test:** `requests-code.test.ts` and `reserved-names.test.ts`.

## 20. A long name could freeze mcpgen

- **What broke:** A very long name in a spec kept mcpgen busy for 11 seconds in one place and about 6 in another.
- **Found by:** GitHub code scanning.
- **Cause:** Two regular expressions retried from every position, so twice the length took four times as long.
- **Fix:** Names are trimmed with a simple loop, and the mock compares paths piece by piece.
- **Test:** `../hostile-input.test.ts` has a time limit.

## 21. GitHub's API failed verification for no reason

- **What broke:** mcpgen said "verification failed" for GitHub's API, but the server was fine. The test calls for 17 of its 1,307 tools were wrong.
- **Found by:** Trying GitHub's API, which was not in the benchmark.
- **Cause:** Some of its bodies list their fields, then use `anyOf` to say which are required. The code that makes test values looked only at the `anyOf` part, so it lost the fields.
- **Fix:** The branch is combined with the schema around it.
- **Test:** `../verify/sample.test.ts`, "anyOf and oneOf next to other keywords".

## 22. Tools asked the model for the API key

- **What broke:** 7 SendGrid tools had an `Authorization` argument, 4 of them required. The model had to ask for the key and could see it.
- **Found by:** Reviewing the SendGrid tools.
- **Cause:** The spec lists the header as a parameter. OpenAPI says tools must ignore that, but mcpgen treated it like any other.
- **Fix:** It is no longer an argument. The server reads it from the environment.
- **Test:** `requests-authorization.test.ts`.
