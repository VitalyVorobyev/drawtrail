import { NO_ANSWER, reportStatus } from "../pwa/reachability";
import { ApiError, NETWORK_ERROR, errorFromBody } from "./errors";
import type { operations, paths } from "./generated/schema";

export const PROFILE_HEADER = "X-Drawtrail-Profile";

/** The acting profile, sent with every request. Set by the profile provider. */
let actingProfileId: string | null = null;

export function setActingProfile(id: string | null): void {
  actingProfileId = id;
}

export function getActingProfile(): string | null {
  return actingProfileId;
}

type JsonOf<T> = T extends { content: { "application/json": infer Body } } ? Body : never;
type OkOf<Op> = Op extends { responses: infer R } ? JsonOf<R[Extract<keyof R, 200 | 201>]> : never;
type QueryOf<Op> = Op extends { parameters: { query?: infer Q } } ? NonNullable<Q> : never;
type BodyOf<Op> = Op extends { requestBody: { content: { "application/json": infer Body } } } ? Body : never;

type GetPath = { [P in keyof paths]: paths[P] extends { get: object } ? P : never }[keyof paths];
type JsonPostPath = {
  [P in keyof paths]: paths[P] extends { post: { requestBody: { content: { "application/json": unknown } } } } ? P : never;
}[keyof paths];

/** The success body of an operation of the contract, by its operation ID. */
export type Ok<K extends keyof operations> = OkOf<operations[K]>;
/** The JSON request body of an operation of the contract. */
export type Body<K extends keyof operations> = BodyOf<operations[K]>;

export type GetResult<P extends GetPath> = OkOf<paths[P]["get"]>;
export type PostResult<P extends JsonPostPath> = OkOf<paths[P]["post"]>;
export type ArtworkListQuery = QueryOf<operations["list_artworks"]>;

interface GetOptions<P extends GetPath> {
  /** Values for `{name}` segments of the path. */
  path?: Readonly<Record<string, string>>;
  query?: QueryOf<paths[P]["get"]>;
  signal?: AbortSignal | undefined;
}

function buildUrl(template: string, path?: Readonly<Record<string, string>>, query?: object): string {
  let url = template.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(path?.[name] ?? ""));
  if (query) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") search.set(key, String(value));
      // A list is sent as the name repeated: `tag=a&tag=b`.
      else if (Array.isArray(value)) for (const item of value) search.append(key, String(item));
    }
    const text = search.toString();
    if (text) url += `?${text}`;
  }
  return url;
}

/** Headers every API request carries, including the acting profile. */
export function apiHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    Accept: "application/json",
    // Tells Cloudflare Access to return 401 instead of a 302 login redirect on expired sessions.
    "X-Requested-With": "XMLHttpRequest",
    ...(actingProfileId ? { [PROFILE_HEADER]: actingProfileId } : {}),
    ...extra,
  };
}

async function send<T>(url: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    reportStatus(NO_ANSWER);
    throw new ApiError(0, NETWORK_ERROR);
  }
  reportStatus(response.status);
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON: an error page from a proxy, or an empty body.
  }
  if (!response.ok) throw errorFromBody(response.status, body);
  return body as T;
}

/** `GET` a JSON endpoint of the contract, typed by its path. */
export function apiGet<P extends GetPath>(path: P, options: GetOptions<P> = {}): Promise<GetResult<P>> {
  return send<GetResult<P>>(buildUrl(path, options.path, options.query), {
    method: "GET",
    headers: apiHeaders(),
    signal: options.signal ?? null,
  });
}

/** `POST` a JSON body to an endpoint of the contract, typed by its path. */
export function apiPost<P extends JsonPostPath>(path: P, body: BodyOf<paths[P]["post"]>): Promise<PostResult<P>> {
  return send<PostResult<P>>(buildUrl(path), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
}

/**
 * Any other call with an optional JSON body. `url` is a concrete address (IDs already encoded);
 * the caller names the result type from the contract with `Ok<"operation_id">`. A `204` resolves
 * with `null`.
 */
export function apiSend<T>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  options: { actingId?: string | null } = {},
): Promise<T> {
  const extra = {
    ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    // As someone other than whoever is acting now: who added a picture that is sent later.
    ...(options.actingId ? { [PROFILE_HEADER]: options.actingId } : {}),
  };
  return send<T>(url, {
    method,
    headers: apiHeaders(extra),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
