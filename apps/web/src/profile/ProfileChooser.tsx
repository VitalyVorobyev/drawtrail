import { Check, Plus } from "lucide-react";
import { useId, useState } from "react";
import type { FormEvent } from "react";

import { errorMessage } from "../api/errors";
import { useCreateProfile } from "../api/queries";
import type { Profile, ProfileKind } from "../api/types";
import { cn } from "../lib/cn";
import { t } from "../messages";
import { Button } from "../ui/Button";
import { Avatar } from "./Avatar";

const KINDS: readonly ProfileKind[] = ["child", "adult"];

export interface ProfileChooserProps {
  profiles: readonly Profile[];
  actingId: string | null;
  onChoose: (id: string) => void;
}

/** The list of people to pick from, and a short form to add someone. No PINs yet (M1-6). */
export function ProfileChooser({ profiles, actingId, onChoose }: ProfileChooserProps) {
  const [adding, setAdding] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {profiles.map((profile) => {
          const current = profile.id === actingId;
          return (
            <li key={profile.id}>
              <button
                type="button"
                aria-pressed={current}
                onClick={() => onChoose(profile.id)}
                className={cn(
                  "flex min-h-16 w-full items-center gap-4 rounded-control border-2 px-4 py-2 text-left transition-colors",
                  current ? "border-accent bg-accent-soft" : "border-line bg-paper-raised hover:border-accent",
                )}
              >
                <Avatar name={profile.display_name} className="size-11 text-lead" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-display text-lead font-semibold">{profile.display_name}</span>
                  <span className="block text-small text-ink-muted">{t(`profile.new.kind.${profile.kind}`)}</span>
                </span>
                {current ? <Check aria-hidden="true" className="shrink-0 text-accent" /> : null}
              </button>
            </li>
          );
        })}
      </ul>
      {adding ? (
        <NewProfileForm
          onCancel={() => setAdding(false)}
          onCreated={(profile) => {
            setAdding(false);
            onChoose(profile.id);
          }}
        />
      ) : (
        <Button variant="quiet" icon={<Plus size={20} />} className="self-start" onClick={() => setAdding(true)}>
          {t("profile.picker.add")}
        </Button>
      )}
    </div>
  );
}

function NewProfileForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: (profile: Profile) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ProfileKind>("child");
  const [missing, setMissing] = useState(false);
  const create = useCreateProfile();
  const nameId = useId();
  const errorId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const displayName = name.trim();
    if (!displayName) {
      setMissing(true);
      return;
    }
    create.mutate({ display_name: displayName, kind }, { onSuccess: onCreated });
  };

  const problem = missing ? t("profile.new.nameRequired") : create.isError ? errorMessage(create.error) : null;

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4 rounded-control border-2 border-line p-4">
      <h3 className="text-lead">{t("profile.new.title")}</h3>
      <div className="flex flex-col gap-1">
        <label htmlFor={nameId} className="text-small font-medium text-ink-muted">
          {t("profile.new.name")}
        </label>
        <input
          id={nameId}
          value={name}
          maxLength={100}
          autoComplete="off"
          autoFocus
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? errorId : undefined}
          onChange={(event) => {
            setName(event.target.value);
            setMissing(false);
          }}
          className="h-11 rounded-control border-2 border-line bg-paper px-3 text-lead text-ink focus:border-accent"
        />
      </div>
      <fieldset>
        <legend className="mb-1 text-small font-medium text-ink-muted">{t("profile.new.kind")}</legend>
        <div className="flex gap-2">
          {KINDS.map((option) => (
            <label
              key={option}
              className={cn(
                "flex h-11 flex-1 cursor-pointer items-center justify-center rounded-control border-2 font-display font-semibold",
                "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
                kind === option ? "border-accent bg-accent-soft" : "border-line",
              )}
            >
              <input
                type="radio"
                name="kind"
                value={option}
                checked={kind === option}
                onChange={() => setKind(option)}
                className="sr-only"
              />
              {t(`profile.new.kind.${option}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {problem ? (
        <p id={errorId} role="alert" className="text-danger">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="quiet" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={create.isPending}>
          {t("profile.new.create")}
        </Button>
      </div>
    </form>
  );
}
