import { useRef } from "react";
import type { ReactNode } from "react";

import { Button } from "./Button";
import type { ButtonVariant } from "./Button";

export interface FilePickProps {
  /** The button's text, also the input's accessible name. */
  label: string;
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  /** Ask a phone for the camera or the microphone directly instead of the file list. */
  capture?: "environment" | "user" | true;
  icon?: ReactNode;
  variant?: ButtonVariant;
  size?: "md" | "sm";
  disabled?: boolean;
  className?: string;
}

/** A button that opens the device's file picker (or camera) and hands back what was chosen. */
export function FilePick({
  label,
  onFiles,
  accept,
  multiple,
  capture,
  icon,
  variant = "soft",
  size = "md",
  disabled,
  className,
}: FilePickProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        capture={capture}
        aria-label={label}
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          // Reset first, so picking the same file again still fires a change.
          event.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
      <Button variant={variant} size={size} icon={icon} disabled={disabled} className={className} onClick={() => input.current?.click()}>
        {label}
      </Button>
    </>
  );
}
