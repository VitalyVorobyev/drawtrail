/**
 * User-facing strings live here, not in components (ADR 0011).
 * Keys are stable; values are English until a second locale is added.
 *
 * `{name}` placeholders are filled by `t(key, { name })`. Plurals are not handled yet: write
 * messages so that a number reads naturally either way ("Added: 3").
 */
export const messages = {
  "app.name": "DrawTrail",
  "app.tagline": "Every drawing tells a story.",

  "nav.label": "Spaces",
  "nav.studio": "Studio",
  "nav.worlds": "Worlds",
  "nav.exhibitions": "Exhibitions",

  "theme.toLight": "Switch to the light look",
  "theme.toDark": "Switch to the dark look",

  "common.close": "Close",
  "common.cancel": "Cancel",
  "common.retry": "Try again",
  "common.loading": "Loading…",
  "common.notifications": "Notifications",

  "profile.acting": "Drawing as {name}",
  "profile.change": "Change who is here",
  "profile.picker.title": "Who's here?",
  "profile.picker.hint": "Pick yourself. New drawings are added under your name.",
  "profile.picker.add": "Someone new",
  "profile.new.title": "Someone new",
  "profile.new.name": "Name",
  "profile.new.kind": "Who is it?",
  "profile.new.kind.child": "Artist",
  "profile.new.kind.adult": "Grown-up",
  "profile.new.create": "Add",
  "profile.new.nameRequired": "Type a name first.",
  "profile.loadFailed": "The studio did not answer.",
  "profile.loadFailed.hint": "Check that DrawTrail is running on the home computer, then try again.",

  "wall.label": "The wall",
  "wall.empty.title": "This wall is waiting for its first drawing",
  "wall.empty.body": "Drop picture files anywhere on this page, or pick them from this device. A photo of a paper drawing works too.",
  "wall.empty.action": "Add drawings",
  "wall.add": "Add drawings",
  "wall.loadFailed": "The wall could not be loaded.",
  "wall.loadingMore": "Fetching more drawings…",
  "wall.dropHint": "Drop to pin them to the wall",
  "wall.tile.untitled": "Untitled drawing",
  "wall.tile.noPreview": "No preview",
  "wall.tile.label": "{title}, {date}",

  "import.title": "Add drawings",
  "import.artist": "Whose drawings are these?",
  "import.choose": "Choose pictures",
  "import.chooseMore": "Choose more",
  "import.dropHint": "You can also drop files anywhere on the wall.",
  "import.cameraHint": "On a phone or tablet you can take a photo right here.",
  "import.list": "Pictures being added",
  "import.status.queued": "Waiting",
  "import.status.uploading": "Sending, {percent}%",
  "import.status.done": "On the wall",
  "import.status.failed": "Not added",
  "import.summary.active": "Adding {done} of {total}",
  "import.summary.done": "Added: {done}",
  "import.summary.failed": "Added: {done}. Not added: {failed}",
  "import.clear": "Clear the list",
  "import.done": "Done",
  "import.toast.done": "Added to the wall: {done}",
  "import.toast.failed": "Added: {done}. Not added: {failed}. Open the list to see why.",
  "import.toast.open": "Open the list",
  "import.noFiles": "Those were not files. Drop picture files from a folder.",

  "viewer.label": "Drawing",
  "viewer.stage": "Drawing. Pinch, scroll or double-tap to zoom, drag to move.",
  "viewer.back": "Back to the wall",
  "viewer.previous": "Previous drawing",
  "viewer.next": "Next drawing",
  "viewer.zoomIn": "Zoom in",
  "viewer.zoomOut": "Zoom out",
  "viewer.fit": "Fit to screen",
  "viewer.untitled": "Untitled",
  "viewer.by": "by {name}",
  "viewer.unknownArtist": "someone not listed",
  "viewer.notFound.title": "This drawing is not on the wall",
  "viewer.notFound.body": "It may have been removed, or the link is wrong.",
  "viewer.noImage.title": "This file cannot be shown here",
  "viewer.noImage.body": "The file itself is safe in the library. This device just cannot draw it.",
  "viewer.loadFailed": "This drawing could not be loaded.",

  "date.unknown": "Date unknown",

  "worlds.empty.title": "Your lore book starts here",
  "worlds.empty.body":
    "Characters, places and whole worlds will get their own pages: a portrait you pick, their story, and every drawing they show up in.",
  "exhibitions.empty.title": "The gallery is still being built",
  "exhibitions.empty.body": "Here you will pick drawings, put them in order, write the wall text and open a show on the big screen.",
  "space.soon": "Not open yet. The Studio comes first.",

  "notFound.title": "Nothing lives at this address",
  "notFound.action": "Go to the Studio",

  "error.network": "The studio did not answer. Check that DrawTrail is running and this device is on the home network.",
  "error.not_found": "That is not in the library any more.",
  "error.invalid_request": "Something in the request was not right.",
  "error.invalid_request.display_name": "That name does not work. Use 1 to 100 characters.",
  "error.invalid_request.file": "That file could not be read.",
  "error.unknown_profile": "That person is not in this library any more. Pick again.",
  "error.payload_too_large": "That file is too big. The limit is 512 MB.",
  "error.unsupported_media_type": "That is not a picture file DrawTrail knows. Try a JPEG, PNG or HEIC.",
  "error.undecodable_image": "The picture is damaged or in a format that cannot be opened.",
  "error.heic_decoder_unavailable": "HEIC photos cannot be previewed on this computer. The file is kept safe.",
  "error.internal": "Something broke inside the studio. Nothing was lost. Try again.",
  "error.cancelled": "Stopped before it finished.",
  "error.unknown": "Something unexpected went wrong. Try again.",
} as const;

export type MessageKey = keyof typeof messages;

export type MessageParams = Readonly<Record<string, string | number>>;

/** The message for `key`, with `{name}` placeholders replaced from `params`. */
export function t(key: MessageKey, params?: MessageParams): string {
  const template: string = messages[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = params[name];
    return value === undefined ? placeholder : String(value);
  });
}

export function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(messages, key);
}
