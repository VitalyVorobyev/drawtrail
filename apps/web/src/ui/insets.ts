/**
 * A full-screen stage (the viewer, the editor, the camera) keeps clear of the notch and the
 * rounded corners, in portrait and landscape; its own bottom bar minds the home indicator with
 * `pb-[max(0.75rem,env(safe-area-inset-bottom))]`. The page reaches under them (`viewport-fit=cover`).
 */
export const STAGE_INSETS = "pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]";

/** Where a button sits in the top-left corner of the full-screen box itself (which the insets above do not pad). */
export const STAGE_CORNER = "absolute top-[calc(env(safe-area-inset-top)+0.75rem)] left-[calc(env(safe-area-inset-left)+0.75rem)]";
