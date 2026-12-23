/**
 * @fileoverview Picks the API's base URL from the server URLs in the spec.
 */

/** The base URL to build in, or why there is none. */
export type BaseUrl =
  | { readonly url: string }
  | { readonly url?: undefined; readonly warning: string };

/** A URL the server can call: `//host` means https, and a host is required. */
function completeUrl(server: string): string | undefined {
  const url = server.startsWith("//") ? `https:${server}` : server;
  // A `{variable}` left in the host is a placeholder nobody filled in.
  if (!/^https?:\/\/[^/?#{}]+([/?#]|$)/i.test(url)) return undefined;
  return URL.canParse(url) ? url : undefined;
}

/** Use the first complete server URL. */
export function resolveBaseUrl(servers: readonly string[] = []): BaseUrl {
  for (const server of servers) {
    const url = completeUrl(server);
    if (url) return { url };
  }
  const problem =
    servers.length === 0
      ? "has no server URL"
      : `only has a relative URL (${servers[0]})`;
  return {
    warning: `The API spec ${problem}. Set MCPGEN_API_BASE_URL to the full URL of the API before starting the server.`,
  };
}
