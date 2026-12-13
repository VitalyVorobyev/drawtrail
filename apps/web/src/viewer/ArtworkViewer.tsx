import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";

import { ApiError, errorMessage } from "../api/errors";
import { WIDE, matches } from "../lib/media";
import { PANEL_KEY, readStored, writeStored } from "../lib/storage";
import { t } from "../messages";
import { Button, IconButton } from "../ui/Button";
import { STAGE_CORNER, STAGE_INSETS } from "../ui/insets";
import { Spinner } from "../ui/Spinner";
import { cn } from "../lib/cn";
import { useWallStepping } from "./useWallStepping";
import { WorkView } from "./WorkView";
import type { PanelState } from "./WorkView";

/**
 * One work at its own address (`/works/:id`): the drawing on a dark stage, and beside it (under
 * it on a phone) everything known about it. Sits on top of the wall as a modal dialog, so closing
 * it returns to the same place on the wall. Left and right step through the wall in the order and
 * with the filters it has; the strip of thumbnails steps through the pages of this work.
 */
export function ArtworkViewer() {
  const { id = "" } = useParams();
  const { work, detail, previous, next, moreComing, goTo, close } = useWallStepping(id);
  // Beside the drawing from the start on a wide screen (unless it was closed there); a phone starts with it out of the way.
  const [panel, setPanel] = useState<PanelState>(() => (matches(WIDE) && readStored(PANEL_KEY) !== "closed" ? "peek" : "closed"));

  const changePanel = (next: PanelState) => {
    setPanel(next);
    if (matches(WIDE)) writeStored(PANEL_KEY, next === "closed" ? "closed" : "open");
  };

  const missing = detail.error instanceof ApiError && detail.error.status === 404;

  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            // Escape first folds what is open on top of the drawing: the details sheet on a small screen, a rest at a time.
            if (panel !== "closed" && !matches(WIDE) && !event.defaultPrevented) {
              event.preventDefault();
              setPanel(panel === "expanded" ? "peek" : "closed");
            }
          }}
          className={cn(
            "animate-fade-in fixed inset-0 z-30 flex flex-col bg-stage text-stage-ink outline-none wide:flex-row",
            STAGE_INSETS,
          )}
        >
          {work ? (
            <WorkView
              key={work.id}
              work={work}
              detail={detail.data}
              previous={previous}
              next={next}
              moreComing={moreComing}
              panel={panel}
              onPanel={changePanel}
              onGoTo={goTo}
              onClose={close}
            />
          ) : (
            <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
              <Dialog.Title className="sr-only">{t("viewer.label")}</Dialog.Title>
              {detail.isError ? (
                <div className="max-w-md">
                  <p className="font-display text-title font-bold">{missing ? t("viewer.notFound.title") : t("viewer.loadFailed")}</p>
                  <p className="mt-2 mb-6 text-stage-ink-muted">{missing ? t("viewer.notFound.body") : errorMessage(detail.error)}</p>
                  <Button variant="stage" onClick={close}>
                    {t("viewer.back")}
                  </Button>
                </div>
              ) : (
                <Spinner label={t("common.loading")} className="text-stage-ink-muted" />
              )}
              <div className={STAGE_CORNER}>
                <IconButton label={t("viewer.back")} variant="stage" onClick={close}>
                  <ArrowLeft size={22} />
                </IconButton>
              </div>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
