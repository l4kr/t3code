export function publicMcpUrl(httpBaseUrl: string | null): string | null {
  if (httpBaseUrl === null || !URL.canParse(httpBaseUrl)) return null;
  const url = new URL(httpBaseUrl);
  return url.protocol === "https:" ? `${url.origin}/mcp` : null;
}
