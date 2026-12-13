/** The Studio's write calls, typed from the contract by operation ID. No React here. */
import { apiSend } from "./client";
import type { Body, Ok } from "./client";

const id = encodeURIComponent;

export const patchArtwork = (artworkId: string, patch: Body<"update_artwork">, options: { actingId?: string | null } = {}) =>
  apiSend<Ok<"update_artwork">>("PATCH", `/api/artworks/${id(artworkId)}`, patch, options);

export const trashArtwork = (artworkId: string) => apiSend<Ok<"trash_artwork">>("DELETE", `/api/artworks/${id(artworkId)}`);

export const restoreArtwork = (artworkId: string) => apiSend<Ok<"restore_artwork">>("POST", `/api/artworks/${id(artworkId)}/restore`);

export const setFavorite = (artworkId: string, favorite: boolean) =>
  apiSend<null>(favorite ? "PUT" : "DELETE", `/api/artworks/${id(artworkId)}/favorite`);

export const putTags = (artworkId: string, labels: string[]) =>
  apiSend<Ok<"set_artwork_tags">>("PUT", `/api/artworks/${id(artworkId)}/tags`, { labels } satisfies Body<"set_artwork_tags">);

/** Puts tags on and takes tags off many works in one go. Up to 1000 works per call. */
export const bulkTags = (change: Body<"bulk_tags">) => apiSend<Ok<"bulk_tags">>("POST", "/api/tags/bulk", change);

export const patchTag = (tagId: string, patch: Body<"update_tag">) => apiSend<Ok<"update_tag">>("PATCH", `/api/tags/${id(tagId)}`, patch);

export const mergeTag = (tagId: string, into: string) =>
  apiSend<Ok<"merge_tag">>("POST", `/api/tags/${id(tagId)}/merge`, { into } satisfies Body<"merge_tag">);

export const deleteTag = (tagId: string) => apiSend<null>("DELETE", `/api/tags/${id(tagId)}`);

export const putStory = (artworkId: string, story: Body<"put_story">) =>
  apiSend<Ok<"put_story">>("PUT", `/api/artworks/${id(artworkId)}/story`, story);

export const addComment = (artworkId: string, text: string) =>
  apiSend<Ok<"add_comment">>("POST", `/api/artworks/${id(artworkId)}/comments`, { text } satisfies Body<"add_comment">);

export const deleteComment = (commentId: string) => apiSend<null>("DELETE", `/api/comments/${id(commentId)}`);

export const reorderPages = (artworkId: string, pageIds: string[]) =>
  apiSend<Ok<"reorder_pages">>("PUT", `/api/artworks/${id(artworkId)}/pages/order`, { page_ids: pageIds } satisfies Body<"reorder_pages">);

export const patchPage = (pageId: string, patch: Body<"update_page">) =>
  apiSend<Ok<"update_page">>("PATCH", `/api/pages/${id(pageId)}`, patch);

export const deletePage = (pageId: string) => apiSend<Ok<"delete_page">>("DELETE", `/api/pages/${id(pageId)}`);

export const putCorrection = (pageId: string, correction: Body<"put_correction">) =>
  apiSend<Ok<"put_correction">>("PUT", `/api/pages/${id(pageId)}/correction`, correction);

export const deleteCorrection = (pageId: string) => apiSend<Ok<"delete_correction">>("DELETE", `/api/pages/${id(pageId)}/correction`);

export const deleteAttachment = (assetId: string) => apiSend<Ok<"delete_attachment">>("DELETE", `/api/assets/${id(assetId)}`);

export const patchProfile = (profileId: string, patch: Body<"update_profile">) =>
  apiSend<Ok<"update_profile">>("PATCH", `/api/profiles/${id(profileId)}`, patch);

export const setPin = (profileId: string, change: Body<"set_pin">) =>
  apiSend<Ok<"set_pin">>("PUT", `/api/profiles/${id(profileId)}/pin`, change);

export const verifyPin = (profileId: string, pin: string) =>
  apiSend<Ok<"verify_pin">>("POST", `/api/profiles/${id(profileId)}/verify-pin`, { pin } satisfies Body<"verify_pin">);

export const emptyTrash = (pin: string | null) =>
  apiSend<Ok<"empty_trash">>("POST", "/api/trash/empty", (pin === null ? {} : { pin }) satisfies Body<"empty_trash">);

/** On a replica: fetch the primary's library now. Answers at once; the status says when it is done. */
export const pullNow = () => apiSend<Ok<"pull">>("POST", "/api/sync/pull");
