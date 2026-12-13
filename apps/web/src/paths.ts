/** The app's addresses, in one place. Each work has its own, so it can be linked and reopened. */
export const paths = {
  studio: "/",
  /** `search` carries the wall's filters along, so previous and next follow the wall as it was. */
  work: (id: string, search = "") => `/works/${encodeURIComponent(id)}${search}`,
  trash: "/trash",
  tags: "/tags",
  /** Who this device is, whose drawings it adds, installing it, and the iPhone Shortcut. */
  setup: "/setup",
} as const;

/** Where the original bytes of a file are served. */
export function originalUrl(sha256: string): string {
  return `/api/media/${sha256}/original`;
}
