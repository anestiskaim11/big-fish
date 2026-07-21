"use client";

import { useEffect, useState } from "react";

const DEFAULT_HEIGHT = 240;
const DEFAULT_WIDTH = 320;

import type { RefObject } from "react";

export function useChartContainerSize(elRef: RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;

    const update = (entry?: ResizeObserverEntry) => {
      const rect = entry?.contentRect ?? el.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };

    update();
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [elRef]);

  return size;
}
