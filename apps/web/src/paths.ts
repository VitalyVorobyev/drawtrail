/** The app's addresses, in one place. Each work has its own, so it can be linked and reopened. */
export const paths = {
  studio: "/",
  work: (id: string) => `/works/${encodeURIComponent(id)}`,
  worlds: "/worlds",
  exhibitions: "/exhibitions",
} as const;

/** Where the original bytes of a file are served. */
export function originalUrl(sha256: string): string {
  return `/api/media/${sha256}/original`;
}
