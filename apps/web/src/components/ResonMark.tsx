interface ResonMarkProps {
  size?: number;
  className?: string;
}

/**
 * Reson Brand Symbol ("The Resonance Aperture"):
 * Three concentric 90° diagonal quarter-arcs in Royal Violet (#8B74FF)
 * converging symmetrically around the Signal Emerald (#34D399) focal core.
 */
export function ResonMark({ size = 28, className = '' }: ResonMarkProps) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center rounded-lg bg-[#11101C] ring-1 ring-[#8B74FF]/35 shrink-0 shadow-sm overflow-hidden select-none ${className}`}
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 64 64" width={size} height={size} fill="none" className="block">
        <g stroke="#8B74FF" strokeWidth="3.8" strokeLinecap="round">
          <path d="M10 32A22 22 0 0 1 32 10" />
          <path d="M16.5 32A15.5 15.5 0 0 1 32 16.5" strokeOpacity="0.82" />
          <path d="M23 32A9 9 0 0 1 32 23" strokeOpacity="0.66" />
          <path d="M54 32A22 22 0 0 1 32 54" />
          <path d="M47.5 32A15.5 15.5 0 0 1 32 47.5" strokeOpacity="0.82" />
          <path d="M41 32A9 9 0 0 1 32 41" strokeOpacity="0.66" />
        </g>
        <circle cx="32" cy="32" r="5" fill="#34D399" />
      </svg>
    </span>
  );
}
