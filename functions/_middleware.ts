interface PagesContext {
  request: Request;
  next: () => Promise<Response>;
}

/**
 * Cloudflare Pages serves the extensionless MCP server card as
 * application/octet-stream (Content-Type overrides in _headers are ignored).
 * The MCP discovery contract expects JSON, so set the media type here.
 */
export async function onRequest(context: PagesContext): Promise<Response> {
  const url = new URL(context.request.url);
  if (!url.pathname.endsWith("/.well-known/mcp")) return context.next();

  const response = await context.next();
  const headers = new Headers(response.headers);
  headers.set("content-type", "application/json");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
