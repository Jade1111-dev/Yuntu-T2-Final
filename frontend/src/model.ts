export const campus =
  typeof document !== "undefined" &&
  document.documentElement.hasAttribute("data-campus");
export const lan =
  typeof document !== "undefined" &&
  document.documentElement.hasAttribute("data-lan");

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly routeStale: boolean,
  ) {
    super(message);
  }
}

export async function request(path: string, body?: object) {
  const res = await fetch(
    "/api/" + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  if (res.status === 401 && !path.startsWith("auth/"))
    window.dispatchEvent(new Event("session-expired"));
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail;
    throw new ApiError(
      typeof detail === "string" ? detail : "Request failed",
      res.status,
      res.headers.get("X-Route-Stale") === "1",
    );
  }
  if (path.startsWith("auth/"))
    window.dispatchEvent(new Event("passenger-changed"));
  return res.json();
}
