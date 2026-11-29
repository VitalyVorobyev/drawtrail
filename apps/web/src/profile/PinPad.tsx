import { Delete } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../lib/cn";
import { t } from "../messages";
import { Button } from "../ui/Button";
import { PIN_MAX, PIN_MIN } from "./pin";

export interface PinPadProps {
  /** What is being asked: "Sam's PIN", "A new PIN". */
  label: string;
  hint?: string;
  /** Said under the dots after a refused entry. */
  problem?: string | null;
  busy?: boolean;
  submitLabel?: string | undefined;
  onSubmit: (pin: string) => void;
  onCancel?: () => void;
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
const keyClass =
  "grid h-14 place-items-center rounded-control bg-paper-sunk font-display text-title font-bold text-ink transition-transform hover:bg-accent-soft active:scale-95 disabled:opacity-50";

/**
 * A number pad for a PIN of 4 to 8 digits. Big keys for a phone; a real field underneath, so a
 * keyboard and a screen reader work as with any password. Mount with a `key` per question, so
 * each one starts empty.
 */
export function PinPad({ label, hint, problem, busy = false, submitLabel, onSubmit, onCancel }: PinPadProps) {
  const [pin, setPin] = useState("");
  const inputId = useId();
  const noteId = useId();
  const ready = pin.length >= PIN_MIN;

  const submit = () => {
    if (!ready || busy) return;
    onSubmit(pin);
    setPin("");
  };
  const press = (digit: string) => setPin((current) => (current.length < PIN_MAX ? current + digit : current));

  return (
    <form
      className="mx-auto flex w-full max-w-xs flex-col items-center gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor={inputId} className="text-center font-display text-lead font-semibold">
        {label}
      </label>
      {/* The dots are the visible state; the field itself is transparent on top of them. */}
      <div className="relative h-12 w-full">
        <div aria-hidden="true" className="flex h-full items-center justify-center gap-2.5">
          {Array.from({ length: Math.max(PIN_MIN, pin.length) }, (_, index) => (
            <span
              key={index}
              className={cn("size-4 rounded-pill border-2", index < pin.length ? "border-accent bg-accent" : "border-line")}
            />
          ))}
        </div>
        <input
          id={inputId}
          type="password"
          inputMode="none"
          autoComplete="off"
          autoFocus
          value={pin}
          maxLength={PIN_MAX}
          aria-describedby={noteId}
          aria-invalid={problem ? true : undefined}
          onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
          className="absolute inset-0 size-full rounded-control border-2 border-transparent bg-transparent text-center text-transparent caret-transparent focus:border-accent"
        />
      </div>
      <p id={noteId} aria-live="polite" className={cn("min-h-5 text-center text-small", problem ? "text-danger" : "text-ink-muted")}>
        {problem ?? hint ?? t("pin.hint")}
      </p>
      <div className="grid w-full grid-cols-3 gap-2">
        {KEYS.map((digit) => (
          <button key={digit} type="button" className={keyClass} disabled={busy} onClick={() => press(digit)}>
            {digit}
          </button>
        ))}
        <button
          type="button"
          aria-label={t("pin.erase")}
          className={keyClass}
          disabled={busy || pin === ""}
          onClick={() => setPin(pin.slice(0, -1))}
        >
          <Delete size={24} aria-hidden="true" />
        </button>
        <button type="button" className={keyClass} disabled={busy} onClick={() => press("0")}>
          0
        </button>
        <span />
      </div>
      <div className="flex w-full gap-2">
        {onCancel ? (
          <Button variant="quiet" className="flex-1" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        ) : null}
        <Button variant="primary" type="submit" className="flex-1" disabled={!ready || busy}>
          {submitLabel ?? t("pin.submit")}
        </Button>
      </div>
    </form>
  );
}
