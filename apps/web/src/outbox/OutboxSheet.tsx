import { RotateCw } from "lucide-react";

import { t } from "../messages";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { useOutbox } from "./OutboxContext";
import { UploadRow } from "./UploadRow";
import { waitingItems } from "./uploadQueue";

/** Everything on this device that has not reached the studio yet, each with its state, a retry and a way to drop it. */
export function OutboxSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { engine, state } = useOutbox();
  const waiting = waitingItems(state.items);
  const notKept = state.storage === "memory" || state.storage === "full";

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("outbox.title")}
      description={waiting.length > 0 ? t("outbox.description") : t("outbox.empty")}
      footer={
        <>
          {waiting.length > 0 ? (
            <Button variant="quiet" icon={<RotateCw size={18} />} className="mr-auto" onClick={() => engine.wake()}>
              {t("outbox.tryNow")}
            </Button>
          ) : null}
          <Button variant="soft" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      {notKept ? (
        <p role="note" className="mb-3 rounded-control border-2 border-line bg-danger-soft p-3 text-small">
          {state.storage === "full" ? t("outbox.storage.full") : t("outbox.storage.memory")}
        </p>
      ) : null}
      {waiting.length > 0 ? (
        <ul aria-label={t("outbox.list")} className="flex flex-col">
          {waiting.map((item) => (
            <UploadRow
              key={item.id}
              item={item}
              onRetry={() => engine.retry(item.id)}
              onRemove={() => engine.remove(item.id)}
              onNavigate={() => onOpenChange(false)}
              held={state.paused}
            />
          ))}
        </ul>
      ) : null}
    </Sheet>
  );
}
