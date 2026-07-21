"use client";

import type { TimeWindow } from "@/lib/types";

const WINDOWS: TimeWindow[] = ["1D", "5D", "1M", "3M", "6M", "1Y", "ALL"];

export function TimeSelector({ value, onChange }: { value: TimeWindow; onChange: (w: TimeWindow) => void }) {
  return (
    <div className="time-selector flex flex-wrap gap-1">
      {WINDOWS.map((w) => (
        <button key={w} type="button" onClick={() => onChange(w)} className={value === w ? "active" : ""}>
          {w}
        </button>
      ))}
    </div>
  );
}
