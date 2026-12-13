/**
 * Which files of the build the service worker stores up front. Every file, with one exception:
 * the font files of scripts the family does not write in. The font packages ship a file per
 * unicode range; the stylesheet names them all and the browser fetches only the ranges a page
 * uses, so the others still load from the server when a Cyrillic or Vietnamese word turns up.
 * Only the Latin range (the `-latin-` file, not `-latin-ext-`) is kept on the device ahead of
 * time. Pure, so it is tested; `vite.config.ts` applies it to the list of the build's files.
 */
export function isPrecached(url: string): boolean {
  const font = /\/(?:[a-z0-9-]+)-([a-z-]+?)-(?:wght|\d+)-normal-[\w-]+\.woff2?$/.exec(url);
  if (font === null) return !/\.woff2?$/.test(url);
  return font[1] === "latin";
}
