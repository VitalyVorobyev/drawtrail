import { ClipboardCopy, Download, Share, SquarePlus } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Navigate } from "react-router";

import { useReadOnlyVisitor } from "../api/queries";
import { t } from "../messages";
import type { MessageKey } from "../messages";
import { paths } from "../paths";
import { ArtistChips } from "../profile/ArtistChips";
import { Avatar } from "../profile/Avatar";
import { useProfile } from "../profile/ProfileContext";
import { detectPlatform, getInstallState, isStandalone, promptInstall, subscribeInstallState } from "../pwa/installHint";
import type { Platform } from "../pwa/installHint";
import { Button } from "../ui/Button";
import { showToast } from "../ui/toast";

/** Where the iPhone Shortcut posts: the same endpoint the app uploads new works to. */
export function shortcutUploadUrl(origin: string): string {
  return `${origin}/api/artworks`;
}

const SHORTCUT_STEPS: readonly MessageKey[] = [
  "setup.shortcut.step1",
  "setup.shortcut.step2",
  "setup.shortcut.step3",
  "setup.shortcut.step4",
  "setup.shortcut.step5",
  "setup.shortcut.step6",
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-panel border-2 border-line bg-paper-raised p-4 sm:p-5">
      <h2 id={id} className="text-lead">
        {title}
      </h2>
      <div className="mt-3 flex flex-col gap-3">{children}</div>
    </section>
  );
}

/** A value to type into another app, with a button that copies it. */
function CopyValue({ label, value }: { label: string; value: string }) {
  const id = useId();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      showToast({ tone: "ok", message: t("setup.copied") });
    } catch {
      // No clipboard here (plain http): the field is selected, for the device's own Copy.
      const field = document.getElementById(id);
      if (field instanceof HTMLInputElement) field.select();
      showToast({ message: t("setup.copyByHand") });
    }
  };
  return (
    <div>
      <label htmlFor={id} className="text-small font-medium text-ink-muted">
        {label}
      </label>
      <div className="mt-1 flex gap-2">
        <input
          id={id}
          readOnly
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className="h-11 min-w-0 flex-1 rounded-control border-2 border-line bg-paper px-3 text-body"
        />
        <Button icon={<ClipboardCopy size={18} />} onClick={() => void copy()} aria-label={t("setup.copy", { what: label })}>
          {t("setup.copyShort")}
        </Button>
      </div>
    </div>
  );
}

function InstallSteps({ platform }: { platform: Platform }) {
  const state = useSyncExternalStore(subscribeInstallState, getInstallState, getInstallState);
  const [standalone] = useState(isStandalone);
  if (standalone) return <p>{t("setup.install.done")}</p>;
  return (
    <>
      {state.canPrompt ? (
        <div>
          <Button variant="primary" icon={<Download size={18} />} onClick={() => void promptInstall()}>
            {t("install.action")}
          </Button>
        </div>
      ) : platform === "ios" ? (
        <ol className="flex flex-col gap-1.5">
          <li className="flex items-center gap-2">
            <Share size={18} aria-hidden="true" className="shrink-0 text-accent" />
            {t("install.ios.share")}
          </li>
          <li className="flex items-center gap-2">
            <SquarePlus size={18} aria-hidden="true" className="shrink-0 text-accent" />
            {t("install.ios.add")}
          </li>
        </ol>
      ) : (
        <p>{platform === "android" ? t("setup.install.android") : t("setup.install.desktop")}</p>
      )}
      {window.isSecureContext ? null : <p className="text-small text-ink-muted">{t("setup.install.https")}</p>}
    </>
  );
}

interface ShortcutValues {
  artistName: string;
  artistId: string;
  /** Recorded as who added the photos (the request header). */
  actingName: string;
  actingId: string;
}

function ShortcutRecipe({ artistName, artistId, actingName, actingId }: ShortcutValues) {
  return (
    <>
      <p>{t("setup.shortcut.intro")}</p>
      <CopyValue label={t("setup.shortcut.url")} value={shortcutUploadUrl(window.location.origin)} />
      <CopyValue label={t("setup.shortcut.artist", { name: artistName })} value={artistId} />
      <CopyValue label={t("setup.shortcut.profile", { name: actingName })} value={actingId} />
      <ol className="flex list-decimal flex-col gap-2 pl-6">
        {SHORTCUT_STEPS.map((key) => (
          <li key={key}>{t(key)}</li>
        ))}
      </ol>
      <p className="rounded-control bg-paper-sunk p-3 text-small">{t("setup.shortcut.googleNote")}</p>
      <p className="rounded-control bg-paper-sunk p-3 text-small">{t("setup.shortcut.noQueue")}</p>
    </>
  );
}

/**
 * Setting up a phone, tablet or computer once: who uses it, whose drawings it adds, putting the
 * app on its home screen, and on an iPhone or iPad a Shortcut for sharing photos from the gallery
 * (iOS has no share target for web apps).
 */
export function SetupPage() {
  const { acting, profiles, openPicker, deviceArtistId, setDeviceArtist } = useProfile();
  const readOnlyVisitor = useReadOnlyVisitor();
  const [platform] = useState(() => detectPlatform(navigator));
  const artist = profiles.find((profile) => profile.id === deviceArtistId) ?? acting;
  const shortcut = { artistName: artist.display_name, artistId: artist.id, actingName: acting.display_name, actingId: acting.id };

  if (readOnlyVisitor) return <Navigate to={paths.studio} replace />;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pt-4 pb-16 sm:px-6">
      <div>
        <h1 className="text-display">{t("setup.title")}</h1>
        <p className="mt-2 text-lead text-ink-muted">{t("setup.intro")}</p>
      </div>

      <Section title={t("setup.who.title")}>
        <div className="flex items-center gap-3">
          <Avatar name={acting.display_name} />
          <p className="min-w-0 flex-1 font-display font-semibold">{t("profile.acting", { name: acting.display_name })}</p>
          <Button size="sm" onClick={openPicker}>
            {t("profile.change")}
          </Button>
        </div>
        <ArtistChips
          profiles={profiles}
          value={deviceArtistId}
          onChange={setDeviceArtist}
          legend={t("setup.artist.legend")}
          name="device-artist"
        />
        <p className="text-small text-ink-muted">{t("setup.artist.hint")}</p>
      </Section>

      <Section title={t("setup.install.title")}>
        <InstallSteps platform={platform} />
      </Section>

      <Section title={t("setup.shortcut.title")}>
        {platform === "ios" ? (
          <ShortcutRecipe {...shortcut} />
        ) : (
          <details>
            <summary className="cursor-pointer font-display font-semibold text-accent">{t("setup.shortcut.show")}</summary>
            <div className="mt-3 flex flex-col gap-3">
              <ShortcutRecipe {...shortcut} />
            </div>
          </details>
        )}
      </Section>
    </div>
  );
}
