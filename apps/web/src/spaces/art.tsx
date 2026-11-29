/**
 * Line drawings for empty screens. Decorative; colours come from tokens through utility classes.
 * Drawn loosely on purpose: a marker on paper, not an icon set.
 */

const frame = "fill-paper-raised stroke-ink";
const line = { fill: "none", strokeWidth: 3, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Three blank sheets taped to the wall. */
export function EmptyWallArt() {
  return (
    <svg viewBox="0 0 320 200" className="w-full" {...line}>
      <g transform="rotate(-7 80 110)">
        <rect x="30" y="52" width="100" height="124" rx="3" className={frame} />
        <rect x="62" y="42" width="36" height="16" rx="2" className="fill-highlight stroke-none" />
      </g>
      <g transform="rotate(4 170 96)">
        <rect x="108" y="30" width="124" height="96" rx="3" className={frame} />
        <rect x="152" y="21" width="36" height="16" rx="2" className="fill-highlight stroke-none" />
        <path d="M128 100c14-26 26-30 38-10s22 8 30-8 14-14 20-4" className="stroke-accent" />
      </g>
      <g transform="rotate(9 250 124)">
        <rect x="210" y="78" width="84" height="104" rx="3" className={frame} />
        <rect x="236" y="69" width="32" height="16" rx="2" className="fill-highlight stroke-none" />
      </g>
    </svg>
  );
}

/** An open book with a map route across it. */
export function WorldsArt() {
  return (
    <svg viewBox="0 0 320 200" className="w-full" {...line}>
      <path d="M160 48c-28-16-64-18-112-8v124c48-10 84-8 112 8 28-16 64-18 112-8V40c-48-10-84-8-112 8Z" className={frame} />
      <path d="M160 48v124" className="stroke-ink" />
      <path d="M72 132c10-22 22-30 34-22s18-2 24-22" className="stroke-accent" strokeDasharray="2 9" />
      <path d="m66 126 12 12m0-12-12 12" className="stroke-accent" />
      <circle cx="222" cy="92" r="20" className="fill-highlight stroke-ink" />
      <path d="M190 146c8-14 20-22 32-22s24 8 32 22" className="stroke-ink" />
    </svg>
  );
}

/** Frames hung in a row on a gallery wall, one spot still empty. */
export function ExhibitionsArt() {
  return (
    <svg viewBox="0 0 320 200" className="w-full" {...line}>
      <path d="M16 178h288" className="stroke-ink" />
      <rect x="34" y="56" width="72" height="92" rx="3" className={frame} />
      <path d="M48 126c10-20 18-24 26-12s14 4 20-14" className="stroke-accent" />
      <rect x="126" y="40" width="84" height="64" rx="3" className={frame} />
      <circle cx="168" cy="72" r="14" className="fill-highlight stroke-ink" />
      <rect x="230" y="62" width="64" height="84" rx="3" className="fill-none stroke-ink-muted" strokeDasharray="3 9" />
      <path d="M70 56 86 34l16 22M150 40l18-22 18 22" className="stroke-ink-muted" strokeWidth="2" />
    </svg>
  );
}
