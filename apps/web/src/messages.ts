/**
 * User-facing strings live here, not in components (ADR 0011).
 * Keys are stable; values are English until a second locale is added.
 */
export const messages = {
  "app.name": "DrawTrail",
  "app.tagline": "Every drawing tells a story.",
  "skeleton.notice": "Nothing on the wall yet. The studio opens in M0.",
} as const;

export type MessageKey = keyof typeof messages;

export function t(key: MessageKey): string {
  return messages[key];
}
