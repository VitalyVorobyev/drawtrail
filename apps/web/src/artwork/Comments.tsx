import { Trash2 } from "lucide-react";
import { useId, useState } from "react";
import type { FormEvent } from "react";

import { useArtworkRefresh } from "../api/queries";
import { addComment, deleteComment } from "../api/studio";
import type { ArtworkDetail } from "../api/types";
import { t } from "../messages";
import { Avatar } from "../profile/Avatar";
import { useProfile } from "../profile/ProfileContext";
import { Button, IconButton } from "../ui/Button";

export const MAX_COMMENT_CHARS = 2000;

function shortDate(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? "" : new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(time);
}

/** What other people said about a work. Kept apart from the story: these are never the artist's voice (ADR 0009). */
export function Comments({ detail, readOnly = false }: { detail: ArtworkDetail; readOnly?: boolean }) {
  const { acting, profiles } = useProfile();
  const [text, setText] = useState("");
  const add = useArtworkRefresh(detail.id, (body: string) => addComment(detail.id, body));
  const remove = useArtworkRefresh(detail.id, deleteComment);
  const headingId = useId();
  const inputId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = text.trim();
    if (!body) return;
    add.mutate(body, { onSuccess: () => setText("") });
  };

  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="text-lead">
        {t("comments.title")}
      </h2>
      <p className="text-small text-ink-muted">{t("comments.hint")}</p>

      {detail.comments.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-3">
          {detail.comments.map((comment) => {
            const author = profiles.find((profile) => profile.id === comment.author_id);
            const name = author?.display_name ?? t("viewer.unknownArtist");
            return (
              <li key={comment.id} className="flex gap-3">
                <Avatar name={name} className="size-8 text-small" />
                <div className="min-w-0 flex-1 rounded-control rounded-tl-sheet bg-paper-sunk px-3 py-2">
                  <p className="text-small text-ink-muted">
                    <span className="font-display font-semibold text-ink">{name}</span> · {shortDate(comment.created_at)}
                  </p>
                  <p className="whitespace-pre-wrap">{comment.text}</p>
                </div>
                {comment.author_id === acting.id && !readOnly ? (
                  <IconButton
                    label={t("comments.delete")}
                    className="size-9! shrink-0 text-ink-muted! pointer-coarse:size-11!"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(comment.id)}
                  >
                    <Trash2 size={16} />
                  </IconButton>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {readOnly ? null : (
        <form onSubmit={submit} className="mt-3 flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <label htmlFor={inputId} className="sr-only">
              {t("comments.add", { name: acting.display_name })}
            </label>
            <textarea
              id={inputId}
              rows={1}
              value={text}
              maxLength={MAX_COMMENT_CHARS}
              placeholder={t("comments.add", { name: acting.display_name })}
              onChange={(event) => setText(event.target.value)}
              className="block min-h-11 w-full rounded-control border-2 border-line bg-paper px-3 py-2 text-ink placeholder:text-ink-muted/80 focus:border-accent"
            />
          </div>
          <Button type="submit" variant="soft" disabled={!text.trim() || add.isPending}>
            {t("comments.send")}
          </Button>
        </form>
      )}
    </section>
  );
}
