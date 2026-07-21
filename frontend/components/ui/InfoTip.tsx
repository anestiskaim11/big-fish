"use client";

/** Small hint icon with hover description (tooltip). */
export function InfoTip({ text, label }: { text: string; label?: string }) {
  return (
    <span className="group relative inline-flex shrink-0 cursor-help align-middle text-[--text-tertiary]">
      <span className="rounded-full border border-[#2a2e3d] bg-[#1a1d28] px-1 text-[10px] leading-none" aria-label={label ?? text}>
        ?
      </span>
      <span
        className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 hidden w-56 max-w-[85vw] -translate-x-1/2 rounded-md border border-[#2a2e3d] bg-[#131722] px-2.5 py-2 text-left text-[11px] font-normal normal-case leading-snug tracking-normal text-[#c7cbd4] shadow-xl group-hover:block"
        role="tooltip"
      >
        {text}
      </span>
    </span>
  );
}
