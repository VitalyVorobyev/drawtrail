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
