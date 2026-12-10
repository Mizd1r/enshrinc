// Admin API client. The panel is served at /<hidden>/ and the API at /<hidden>/api, so every
// call is relative. The session cookie is HttpOnly; every write sends the admin header (CSRF).
export class AdminError extends Error {
  status: number; code: string;
  constructor(status: number, body: any) { super(typeof body?.message === "string" ? body.message : `HTTP ${status}`); this.status = status; this.code = body?.error ?? "error"; }
}

let onLoggedOut: () => void = () => {};
export const setLoggedOutHandler = (f: () => void) => { onLoggedOut = f; };

export async function api<T = any>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`api/${path}`, {
      method, credentials: "same-origin",
      headers: { "x-enshrinc-admin": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new AdminError(0, { error: "network", message: "Нет связи с сервером" }); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "login") onLoggedOut();
  if (!r.ok) throw new AdminError(r.status, j);
  return j as T;
}

export const PREVIEW_KEY = "enshrinc.adminPreview";
