import { useQueryClient } from "@tanstack/react-query";
import { Download, KeyRound } from "lucide-react";
import { useId, useState } from "react";
import type { FormEvent } from "react";

import { errorMessage } from "../api/errors";
import { applyProfile, useUpdateProfile } from "../api/queries";
import { setPin } from "../api/studio";
import type { Profile, ProfileKind } from "../api/types";
import { t } from "../messages";
import { Button } from "../ui/Button";
import { Segmented, inputClass, labelClass } from "../ui/Field";
import { showToast } from "../ui/toast";
import { enterPin, needsPin, pinProblemKey, restartPinChange, startPinChange } from "./pin";
import type { PinChangeState } from "./pin";
import { PinPad } from "./PinPad";

const KINDS: readonly ProfileKind[] = ["child", "adult"];

type PinTask = { kind: "set"; state: PinChangeState } | { kind: "remove" };

/** Edit a person: name, artist or grown-up, birthday, and for a grown-up the PIN. */
export function ProfileEditor({ profile, onDone, readOnly = false }: { profile: Profile; onDone: () => void; readOnly?: boolean }) {
  const client = useQueryClient();
  const update = useUpdateProfile();
  const [name, setName] = useState(profile.display_name);
  const [kind, setKind] = useState<ProfileKind>(profile.kind);
  const [birth, setBirth] = useState(profile.birth_date ?? "");
  const [missing, setMissing] = useState(false);
  const [pinTask, setPinTask] = useState<PinTask | null>(null);
  const [pinProblem, setPinProblem] = useState<string | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [round, setRound] = useState(0);
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const nameId = useId();
  const birthId = useId();
  const errorId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const displayName = name.trim();
    if (!displayName) {
      setMissing(true);
      return;
    }
    update.mutate({ id: profile.id, patch: { display_name: displayName, kind, birth_date: birth || null } }, { onSuccess: onDone });
  };

  const sendPin = async (currentPin: string | null, pin: string | null) => {
    setPinBusy(true);
    try {
      applyProfile(client, await setPin(profile.id, { current_pin: currentPin, pin }));
      setPinTask(null);
      setPinProblem(null);
      showToast({ tone: "ok", message: pin === null ? t("pin.removed") : t("pin.saved") });
    } catch (error) {
      const key = pinProblemKey(error);
      setPinProblem(key ? t(key) : errorMessage(error));
      // The PIN in force was wrong: start over from it.
      if (needsPin(error)) setPinTask((task) => (task?.kind === "set" ? { kind: "set", state: restartPinChange() } : task));
    } finally {
      setPinBusy(false);
      setRound((value) => value + 1);
    }
  };

  const onPin = (entry: string) => {
    if (!pinTask) return;
    if (pinTask.kind === "remove") {
      void sendPin(entry, null);
      return;
    }
    const { state, request } = enterPin(pinTask.state, entry);
    setPinProblem(state.mismatch ? t("pin.problem.mismatch") : null);
    setPinTask({ kind: "set", state });
    setRound((value) => value + 1);
    if (request) void sendPin(request.current_pin, request.pin);
  };

  if (pinTask) {
    const label =
      pinTask.kind === "remove" || pinTask.state.step === "current"
        ? t("pin.ask.current", { name: profile.display_name })
        : pinTask.state.step === "new"
          ? t("pin.ask.new")
          : t("pin.ask.repeat");
    return (
      <PinPad
        key={round}
        label={label}
        problem={pinProblem}
        busy={pinBusy}
        submitLabel={pinTask.kind === "remove" ? t("pin.remove") : undefined}
        onSubmit={onPin}
        onCancel={() => {
          setPinTask(null);
          setPinProblem(null);
        }}
      />
    );
  }

  const problem = missing ? t("profile.new.nameRequired") : update.isError ? errorMessage(update.error) : null;
  // The PIN belongs to the saved profile: an artist turned grown-up gets one after saving.
  const canHavePin = profile.kind === "adult" && kind === "adult";

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1">
          <label htmlFor={nameId} className={labelClass}>
            {t("profile.new.name")}
          </label>
          <input
            id={nameId}
            value={name}
            maxLength={100}
            autoComplete="off"
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? errorId : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setMissing(false);
            }}
            className={`${inputClass} text-lead`}
          />
        </div>
        <Segmented
          label={t("profile.new.kind")}
          value={kind}
          options={KINDS.map((value) => ({ value, label: t(`profile.new.kind.${value}`) }))}
          onChange={setKind}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor={birthId} className={labelClass}>
            {t("profile.edit.birth")}
          </label>
          <input
            id={birthId}
            type="date"
            value={birth}
            max={today}
            onChange={(event) => setBirth(event.target.value)}
            className={inputClass}
          />
          <p className="text-small text-ink-muted">{t("profile.edit.birthHint")}</p>
        </div>

        {canHavePin && !readOnly ? (
          <div className="rounded-control border-2 border-line p-3">
            <p className="flex items-center gap-2 font-display font-semibold">
              <KeyRound size={18} aria-hidden="true" />
              {profile.has_pin ? t("pin.status.set") : t("pin.status.none")}
            </p>
            <p className="mt-1 text-small text-ink-muted">{t("pin.explain")}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setPinTask({ kind: "set", state: startPinChange(profile.has_pin) })}>
                {profile.has_pin ? t("pin.change") : t("pin.set")}
              </Button>
              {profile.has_pin ? (
                <Button size="sm" variant="quiet" onClick={() => setPinTask({ kind: "remove" })}>
                  {t("pin.remove")}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </fieldset>

      {profile.kind === "adult" ? (
        <div className="rounded-control border-2 border-line p-3">
          <p className="font-display font-semibold">{t("export.title")}</p>
          <p className="mt-1 text-small text-ink-muted">{t("export.hint")}</p>
          <a
            href={`/api/export?profile=${encodeURIComponent(profile.id)}`}
            download
            className="mt-2 inline-flex h-9 pointer-coarse:h-11 items-center gap-2 rounded-control bg-paper-sunk px-3 font-display text-small font-semibold text-ink hover:bg-accent-soft"
          >
            <Download size={16} aria-hidden="true" />
            {t("export.download")}
          </a>
        </div>
      ) : null}

      {problem ? (
        <p id={errorId} role="alert" className="text-danger">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="quiet" onClick={onDone}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={update.isPending || readOnly}>
          {t("common.save")}
        </Button>
      </div>
    </form>
  );
}
