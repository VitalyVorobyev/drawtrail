/** The toast store: short messages that appear, say one thing and leave. No React here. */

export type ToastTone = "info" | "ok" | "danger";

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
  action: ToastAction | null;
}

export interface ToastInput {
  message: string;
  tone?: ToastTone;
  action?: ToastAction;
  /** Milliseconds before it leaves by itself. Defaults to 6 s; errors stay 10 s. */
  duration?: number;
}

let toasts: readonly Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function emit(next: readonly Toast[]): void {
  toasts = next;
  for (const listener of listeners) listener();
}

export function getToasts(): readonly Toast[] {
  return toasts;
}

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function dismissToast(id: number): void {
  const timer = timers.get(id);
  if (timer !== undefined) clearTimeout(timer);
  timers.delete(id);
  emit(toasts.filter((toast) => toast.id !== id));
}

/** Shows a toast and returns its id. At most three are kept; the oldest leaves first. */
export function showToast(input: ToastInput): number {
  const id = nextId;
  nextId += 1;
  const tone = input.tone ?? "info";
  const next = [...toasts, { id, message: input.message, tone, action: input.action ?? null }];
  for (const dropped of next.slice(0, -3)) dismissToast(dropped.id);
  emit(next.slice(-3));
  timers.set(
    id,
    setTimeout(() => dismissToast(id), input.duration ?? (tone === "danger" ? 10_000 : 6_000)),
  );
  return id;
}

/** For tests: forget everything. */
export function resetToasts(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  emit([]);
}
