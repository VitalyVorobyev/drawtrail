import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { setActingProfile } from "../api/client";
import { useProfiles } from "../api/queries";
import { PROFILE_KEY, readStored, writeStored } from "../lib/storage";
import { t } from "../messages";
import { getReachability, subscribeReachability } from "../pwa/reachability";
import { useAutoRetry } from "../pwa/useAutoRetry";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Sheet } from "../ui/Sheet";
import { Spinner } from "../ui/Spinner";
import { ProfileChooser } from "./ProfileChooser";
import { ProfileContext } from "./ProfileContext";
import type { ProfileContextValue } from "./ProfileContext";

/**
 * Knows who is using this device. Until someone is chosen it shows the "who's here?" screen
 * instead of the app, so every work is added under a real name. The choice is remembered in
 * this browser. It is not a security boundary (ADR 0007).
 */
export function ProfileProvider({ children }: { children: ReactNode }) {
  const profiles = useProfiles();
  const [chosenId, setChosenId] = useState<string | null>(() => readStored(PROFILE_KEY));
  const [pickerOpen, setPickerOpen] = useState(false);

  const list = profiles.data;
  // The app opens from the device even when the home server is out of reach (the service worker):
  // say so at the first unanswered request, and keep asking until it answers.
  const unreachable = useSyncExternalStore(subscribeReachability, getReachability, getReachability) === "unreachable";
  const failed = !list && (profiles.isError || unreachable);
  const { refetch } = profiles;
  useAutoRetry(failed, () => void refetch());
  const acting = list?.find((profile) => profile.id === chosenId) ?? null;

  const choose = useCallback((id: string) => {
    setActingProfile(id);
    writeStored(PROFILE_KEY, id);
    setChosenId(id);
    setPickerOpen(false);
  }, []);

  const value = useMemo<ProfileContextValue | null>(() => {
    if (!list || !acting) return null;
    return { profiles: list, acting, choose, openPicker: () => setPickerOpen(true) };
  }, [list, acting, choose]);

  if (!list) {
    return (
      <main className="grid min-h-dvh place-items-center pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        {failed ? (
          <EmptyState
            title={t("profile.loadFailed")}
            body={t("profile.loadFailed.hint")}
            action={
              <Button variant="primary" disabled={profiles.isFetching && !profiles.isError} onClick={() => void refetch()}>
                {t("common.retry")}
              </Button>
            }
          />
        ) : (
          <Spinner label={t("common.loading")} className="text-ink-muted" />
        )}
      </main>
    );
  }

  if (!value) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-10">
        <p className="font-display text-lead font-bold text-accent">{t("app.name")}</p>
        <h1 className="mt-2 text-display">{t("profile.picker.title")}</h1>
        <p className="mt-3 mb-6 text-lead text-ink-muted">{t("profile.picker.hint")}</p>
        <ProfileChooser profiles={list} actingId={null} onChoose={choose} />
      </main>
    );
  }

  return (
    <ProfileContext value={value}>
      {children}
      <Sheet open={pickerOpen} onOpenChange={setPickerOpen} title={t("profile.picker.title")} description={t("profile.picker.hint")}>
        <ProfileChooser profiles={list} actingId={value.acting.id} onChoose={choose} />
      </Sheet>
    </ProfileContext>
  );
}
