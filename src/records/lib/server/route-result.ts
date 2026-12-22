/**
 * A route handler's response as plain data, so the same write logic can back
 * both an API route (NextResponse.json(body, { status })) and an MCP tool.
 */
export type RouteResult<T extends Record<string, unknown> = Record<string, unknown>> = {
  status: number;
  body: T;
};

export function routeResult<T extends Record<string, unknown>>(
  body: T,
  status = 200,
): RouteResult<T> {
  return { status, body };
}

export function isRouteSuccess(result: RouteResult): boolean {
  return result.status >= 200 && result.status < 300;
}
