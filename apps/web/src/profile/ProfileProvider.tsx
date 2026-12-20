import { LogIn, Monitor, Smartphone } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import { setActingProfile } from "../api/client";
import { useLibrary, useProfiles } from "../api/queries";
import { PROFILE_KEY, readStored, writeStored } from "../lib/storage";
import { t } from "../messages";
import { paths } from "../paths";
import { LOCAL_COPY_URL, offerLocalCopyHere } from "../pwa/localCopy";
import { ACCESS_LOGIN_URL, getReachability, subscribeReachability } from "../pwa/reachability";
import { useAutoRetry } from "../pwa/useAutoRetry";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Sheet } from "../ui/Sheet";
import { Spinner } from "../ui/Spinner";
import { deviceArtist, readCachedProfiles, readDeviceArtist, writeCachedProfiles, writeDeviceArtist } from "./deviceProfiles";
import { ProfileChooser } from "./ProfileChooser";
import { ProfileContext } from "./ProfileContext";
import type { ProfileContextValue } from "./ProfileContext";

/**
 * Knows who is using this device. Until someone is chosen it shows the "who's here?" screen
 * instead of the app, so every work is added under a real name. The choice is remembered in
 * this browser. It is not a security boundary (ADR 0007).
 *
 * The list of profiles is kept on the device too: a device that has been set up once opens from
 * that copy straight away, also while the studio is asleep, so the camera works and photos wait
 * in the outbox. The server's answer replaces the copy when it comes.
 */
export function ProfileProvider({ children }: { children: ReactNode }) {
  const library = useLibrary();
  const profiles = useProfiles();
  const [cached] = useState(readCachedProfiles);
  const [chosenId, setChosenId] = useState<string | null>(() => readStored(PROFILE_KEY));
  const [storedArtist, setStoredArtist] = useState<string | null>(readDeviceArtist);
  const [pickerOpen, setPickerOpen] = useState(false);

  const fresh = profiles.data;
  useEffect(() => {
    if (fresh) writeCachedProfiles(fresh);
  }, [fresh]);
  const list = fresh ?? cached;
  // The app opens from the device even when the home server is out of reach (the service worker):
  // say so at the first unanswered request, and keep asking until it answers.
  const reachability = useSyncExternalStore(subscribeReachability, getReachability, getReachability);
  const authRequired = reachability === "auth_required";
  const unreachable = reachability === "unreachable";
  const failed = !list && (profiles.isError || unreachable) && !authRequired;
  const { refetch } = profiles;
  useAutoRetry(failed, () => void refetch());
  const readOnlyVisitor = library.data?.role === "primary" && library.data.can_write === false;
  // Wait for library access info before flashing "Who's here?" to a read-only visitor.
  const waitingForRole = !chosenId && library.isPending && !library.isError && !authRequired && !unreachable;
  const acting = list?.find((profile) => profile.id === chosenId) ?? (readOnlyVisitor ? (list?.[0] ?? null) : null);

  const choose = useCallback((id: string) => {
    setActingProfile(id);
    writeStored(PROFILE_KEY, id);
    setChosenId(id);
    setPickerOpen(false);
  }, []);

  const setDeviceArtist = useCallback((id: string) => {
    writeDeviceArtist(id);
    setStoredArtist(id);
  }, []);

  const value = useMemo<ProfileContextValue | null>(() => {
    if (!list || !acting) return null;
    return {
      profiles: list,
      acting,
      choose,
      openPicker: () => setPickerOpen(true),
      deviceArtistId: deviceArtist(list, acting.id, storedArtist),
      setDeviceArtist,
    };
  }, [list, acting, choose, storedArtist, setDeviceArtist]);

  if (!list || (!value && waitingForRole)) {
    return (
      <main className="grid min-h-dvh place-items-center pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        {authRequired ? (
          <AuthRequired />
        ) : failed ? (
          <Unreachable onRetry={() => void refetch()} />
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
        <Link
          to={paths.setup}
          onClick={() => setPickerOpen(false)}
          className="mt-4 flex h-11 items-center gap-2 font-display font-semibold text-accent underline underline-offset-4"
        >
          <Smartphone size={18} aria-hidden="true" />
          {t("setup.open")}
        </Link>
      </Sheet>
    </ProfileContext>
  );
}

/** Cloudflare Access needs a fresh sign-in before the studio can load its profiles. */
function AuthRequired() {
  return (
    <EmptyState
      title={t("auth.banner")}
      body={t("auth.banner.hint")}
      action={
        <a
          href={ACCESS_LOGIN_URL}
          className="inline-flex h-11 items-center gap-2 rounded-pill bg-accent px-5 font-display font-semibold text-accent-ink hover:opacity-95"
        >
          <LogIn size={18} aria-hidden="true" />
          {t("auth.signIn")}
        </a>
      }
    />
  );
}

/** A device that has never reached the studio cannot show anything yet. On the Mac with the copy, the copy is a click away. */
function Unreachable({ onRetry }: { onRetry: () => void }) {
  const [localCopy] = useState(offerLocalCopyHere);
  return (
    <EmptyState
      title={t("profile.loadFailed")}
      body={t("profile.loadFailed.hint")}
      action={
        <div className="flex flex-col items-center gap-3">
          <Button variant="primary" onClick={onRetry}>
            {t("common.retry")}
          </Button>
          {localCopy ? (
            <a
              href={LOCAL_COPY_URL}
              className="flex items-center gap-2 font-display font-semibold text-accent underline underline-offset-4"
            >
              <Monitor size={18} aria-hidden="true" />
              {t("offline.localCopy")}
            </a>
          ) : null}
        </div>
      }
    />
  );
}
