import { useCallback, useEffect, useRef, useState } from "react";

/** Recording formats to try, best first. Chrome and Firefox make WebM or Ogg with Opus; Safari makes MP4 with AAC. */
export const AUDIO_MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"] as const;

/** The first candidate this browser can record; an empty string lets the browser choose. */
export function pickAudioMime(isSupported: (mime: string) => boolean): string {
  return AUDIO_MIME_CANDIDATES.find((mime) => isSupported(mime)) ?? "";
}

/** A file extension for a recording's type, so the stored name says what it is. */
export function audioExtension(mime: string): string {
  const type = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "audio/mp4" || type === "audio/aac" || type === "audio/x-m4a") return "m4a";
  if (type === "audio/ogg") return "ogg";
  if (type === "audio/mpeg") return "mp3";
  if (type === "audio/wav" || type === "audio/x-wav") return "wav";
  return "webm";
}

export interface RecordingSupport {
  isSecureContext: boolean;
  hasMicrophoneApi: boolean;
  hasMediaRecorder: boolean;
}

/**
 * Whether the page itself can record. Browsers give the microphone only to secure pages
 * (https, or localhost), so over the home network's plain http this is false and the file
 * picker stands in (ADR 0007).
 */
export function canRecord(support: RecordingSupport): boolean {
  return support.isSecureContext && support.hasMicrophoneApi && support.hasMediaRecorder;
}

export function recordingSupport(): RecordingSupport {
  return {
    isSecureContext: typeof window !== "undefined" && window.isSecureContext,
    hasMicrophoneApi: typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function",
    hasMediaRecorder: typeof MediaRecorder !== "undefined",
  };
}

export type RecorderStatus = "idle" | "starting" | "recording" | "denied" | "failed";

export interface Recorder {
  status: RecorderStatus;
  /** Whole seconds recorded so far. */
  seconds: number;
  start: () => void;
  /** Ends the recording and hands the file to `onRecorded`. */
  stop: () => void;
  /** Ends the recording and throws it away. */
  cancel: () => void;
}

/** Records the microphone with `MediaRecorder` and hands back one file per recording. */
export function useRecorder(onRecorded: (file: File) => void): Recorder {
  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const keep = useRef(true);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const deliver = useRef(onRecorded);
  useEffect(() => {
    deliver.current = onRecorded;
  }, [onRecorded]);

  const release = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    for (const track of recorder.current?.stream.getTracks() ?? []) track.stop();
    recorder.current = null;
  }, []);

  // Leaving the page mid-recording lets go of the microphone.
  useEffect(
    () => () => {
      keep.current = false;
      if (recorder.current?.state === "recording") recorder.current.stop();
      release();
    },
    [release],
  );

  const start = useCallback(() => {
    if (recorder.current) return;
    setStatus("starting");
    setSeconds(0);
    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (cause) {
        setStatus(
          cause instanceof DOMException && (cause.name === "NotAllowedError" || cause.name === "SecurityError") ? "denied" : "failed",
        );
        return;
      }
      try {
        const mime = pickAudioMime((candidate) => MediaRecorder.isTypeSupported(candidate));
        const active = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        const chunks: Blob[] = [];
        active.addEventListener("dataavailable", (event) => {
          if (event.data.size > 0) chunks.push(event.data);
        });
        active.addEventListener("stop", () => {
          const type = active.mimeType || mime || "audio/webm";
          const wanted = keep.current;
          release();
          setStatus("idle");
          if (wanted && chunks.length > 0) {
            deliver.current(new File(chunks, `story.${audioExtension(type)}`, { type: type.split(";")[0] ?? type }));
          }
        });
        active.addEventListener("error", () => {
          release();
          setStatus("failed");
        });
        recorder.current = active;
        keep.current = true;
        active.start();
        const began = Date.now();
        timer.current = setInterval(() => setSeconds(Math.floor((Date.now() - began) / 1000)), 250);
        setStatus("recording");
      } catch {
        for (const track of stream.getTracks()) track.stop();
        recorder.current = null;
        setStatus("failed");
      }
    })();
  }, [release]);

  const end = useCallback((wanted: boolean) => {
    keep.current = wanted;
    if (recorder.current?.state === "recording") recorder.current.stop();
  }, []);

  return { status, seconds, start, stop: () => end(true), cancel: () => end(false) };
}

/** `75` → "1:15". */
export function formatSeconds(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
