import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ImageOff, Trash2, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate } from "react-router";

import { ApiError, errorMessage } from "../api/errors";
import { applyDetail, queryKeys, useReadOnly, useReadOnlyVisitor, useTrash } from "../api/queries";
import { emptyTrash, restoreArtwork } from "../api/studio";
import type { ArtworkSummary } from "../api/types";
import { t } from "../messages";
import { paths } from "../paths";
import { needsPin, pinProblemKey } from "../profile/pin";
import { PinPad } from "../profile/PinPad";
import { useProfile } from "../profile/ProfileContext";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Sheet } from "../ui/Sheet";
import { Spinner } from "../ui/Spinner";
import { showToast } from "../ui/toast";

/** Works taken off the wall. They stay here, whole, until a grown-up empties the trash. */
export function TrashPage() {
  const client = useQueryClient();
  const trash = useTrash();
  const [confirming, setConfirming] = useState(false);
  const readOnly = useReadOnly();
  const readOnlyVisitor = useReadOnlyVisitor();
  const works = useMemo(() => trash.data?.pages.flatMap((page) => page.items) ?? [], [trash.data]);

  if (readOnlyVisitor) return <Navigate to={paths.studio} replace />;

  const refresh = () => {
    void client.invalidateQueries({ queryKey: queryKeys.trash });
    void client.invalidateQueries({ queryKey: queryKeys.walls });
    void client.invalidateQueries({ queryKey: queryKeys.tags });
  };

  const restore = (work: ArtworkSummary) => {
    restoreArtwork(work.id).then(
      (restored) => {
        applyDetail(client, restored);
        refresh();
        showToast({ tone: "ok", message: t("trash.restored") });
      },
      (error: unknown) => showToast({ tone: "danger", message: errorMessage(error) }),
    );
  };

  return (
    <div className="mx-auto max-w-5xl px-3 pt-2 pb-10 sm:px-5">
      <Link to={paths.studio} className="inline-flex h-11 items-center gap-2 rounded-control font-display font-semibold text-accent">
        <ArrowLeft size={18} aria-hidden="true" />
        {t("viewer.back")}
      </Link>
      <div className="mt-2 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-display">{t("trash.title")}</h1>
          <p className="mt-1 max-w-[60ch] text-ink-muted">{t("trash.hint")}</p>
        </div>
        {works.length > 0 && !readOnly ? (
          <Button icon={<Trash2 size={18} />} className="text-danger!" onClick={() => setConfirming(true)}>
            {t("trash.empty")}
          </Button>
        ) : null}
      </div>

      {trash.isPending ? (
        <div className="grid min-h-[40dvh] place-items-center">
          <Spinner label={t("common.loading")} className="text-ink-muted" />
        </div>
      ) : trash.isError ? (
        <EmptyState
          title={t("trash.loadFailed")}
          body={errorMessage(trash.error)}
          action={
            <Button variant="primary" onClick={() => void trash.refetch()}>
              {t("common.retry")}
            </Button>
          }
        />
      ) : works.length === 0 ? (
        <EmptyState title={t("trash.none.title")} body={t("trash.none.body")} />
      ) : (
        <>
          <ul aria-label={t("trash.list")} className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {works.map((work) => {
              const title = work.title ?? t("wall.tile.untitled");
              return (
                <li key={work.id} className="flex flex-col overflow-hidden rounded-control border-2 border-line bg-paper-raised">
                  <Link to={paths.work(work.id)} aria-label={title} className="block aspect-square bg-paper-sunk -outline-offset-4">
                    {work.cover ? (
                      <img src={work.cover.thumbnail_url} alt="" loading="lazy" className="size-full object-cover" />
                    ) : (
                      <span className="grid size-full place-items-center text-ink-muted">
                        <ImageOff aria-hidden="true" />
                      </span>
                    )}
                  </Link>
                  <div className="flex items-center gap-1 p-2">
                    <p className="min-w-0 flex-1 truncate font-display font-semibold">{title}</p>
                    {readOnly ? null : (
                      <Button
                        size="sm"
                        icon={<Undo2 size={16} />}
                        aria-label={t("trash.restoreNamed", { title })}
                        onClick={() => restore(work)}
                      >
                        {t("trash.restore")}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {trash.hasNextPage ? (
            <div className="mt-6 flex justify-center">
              <Button disabled={trash.isFetchingNextPage} onClick={() => void trash.fetchNextPage()}>
                {t("trash.more")}
              </Button>
            </div>
          ) : null}
        </>
      )}

      <EmptyTrashSheet open={confirming} count={works.length} more={trash.hasNextPage} onOpenChange={setConfirming} onEmptied={refresh} />
    </div>
  );
}

interface EmptyTrashSheetProps {
  open: boolean;
  /** How many works are shown in the trash; there may be more when `more`. */
  count: number;
  more: boolean;
  onOpenChange: (open: boolean) => void;
  onEmptied: () => void;
}

/**
 * The one step that deletes for good. Only a grown-up profile may take it, with its PIN if it
 * has one; the server enforces both (`adult_required`, `pin_required`, `pin_incorrect`).
 */
function EmptyTrashSheet({ open, count, more, onOpenChange, onEmptied }: EmptyTrashSheetProps) {
  const { acting, openPicker } = useProfile();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Set when the server asks for a PIN the cached profile did not know about.
  const [pinWanted, setPinWanted] = useState(false);
  const [refusedAdult, setRefusedAdult] = useState(false);
  const [round, setRound] = useState(0);

  const adult = acting.kind === "adult" && !refusedAdult;
  const askPin = adult && (acting.has_pin || pinWanted);

  const close = (next: boolean) => {
    if (!next) {
      setProblem(null);
      setPinWanted(false);
      setRefusedAdult(false);
    }
    onOpenChange(next);
  };

  const run = async (pin: string | null) => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await emptyTrash(pin);
      close(false);
      onEmptied();
      showToast({ tone: "ok", message: t("trash.emptied", { count: result.artworks_deleted }) });
    } catch (error) {
      const key = pinProblemKey(error);
      if (needsPin(error)) setPinWanted(true);
      if (error instanceof ApiError && error.code === "adult_required") setRefusedAdult(true);
      setProblem(key ? t(key) : errorMessage(error));
    } finally {
      setBusy(false);
      setRound((value) => value + 1);
    }
  };

  const warning = more ? t("trash.empty.warningAll") : t("trash.empty.warning", { count });

  return (
    <Sheet open={open} onOpenChange={close} title={t("trash.empty.title")} description={adult ? warning : t("trash.empty.adultOnly")}>
      {!adult ? (
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onClick={() => close(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              close(false);
              openPicker();
            }}
          >
            {t("profile.change")}
          </Button>
        </div>
      ) : askPin ? (
        <PinPad
          key={round}
          label={t("pin.ask.current", { name: acting.display_name })}
          problem={problem}
          busy={busy}
          submitLabel={t("trash.empty.confirm")}
          onSubmit={(pin) => void run(pin)}
          onCancel={() => close(false)}
        />
      ) : (
        <>
          {problem ? (
            <p role="alert" className="mb-3 text-danger">
              {problem}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="quiet" onClick={() => close(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" className="bg-danger! hover:bg-danger!" disabled={busy} onClick={() => void run(null)}>
              {t("trash.empty.confirm")}
            </Button>
          </div>
        </>
      )}
    </Sheet>
  );
}
