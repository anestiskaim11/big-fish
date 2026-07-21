"use client";

import type { NewsArticle } from "@/lib/dataAdapter";
import { formatDistanceToNow } from "date-fns";
import { ExternalLink } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface NewsMarkerPopoverProps {
  article: NewsArticle;
  clientX: number;
  clientY: number;
  onClose: () => void;
}

const MARGIN = 8;
const GAP_ABOVE = 12;

function sourceLine(a: NewsArticle): string {
  const src = a.source?.trim() || "News";
  const rel = formatDistanceToNow(a.createdAt, { addSuffix: true });
  return `${src} · ${rel}`;
}

export function NewsMarkerPopover({ article, clientX, clientY, onClose }: NewsMarkerPopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = clientX - w / 2;
    let top = clientY - h - GAP_ABOVE;
    left = Math.max(MARGIN, Math.min(left, window.innerWidth - w - MARGIN));
    top = Math.max(MARGIN, Math.min(top, window.innerHeight - h - MARGIN));
    setBox({ left, top });
  }, [article.id, clientX, clientY]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <button
        type="button"
        className="fixed inset-0 z-[40] cursor-default bg-transparent"
        aria-label="Dismiss news preview"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="news-marker-popover-title"
        className="fixed z-[45] w-[min(22rem,calc(100vw-16px))] rounded-lg border border-[#2a2e39] bg-[#1e222d] p-3 text-left shadow-xl"
        style={
          box
            ? { left: box.left, top: box.top }
            : { left: clientX, top: clientY, visibility: "hidden" as const }
        }
      >
        <p className="text-[11px] text-[#868993]">{sourceLine(article)}</p>
        <h2 id="news-marker-popover-title" className="mt-1 line-clamp-3 text-sm font-semibold leading-snug text-[#d1d4dc]">
          {article.headline}
        </h2>
        {article.summary ? (
          <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-[#9aa0ab]">{article.summary}</p>
        ) : null}
        {article.imageUrl ? (
          <div className="relative mt-2 h-24 w-full overflow-hidden rounded bg-[#2a2e39]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={article.imageUrl}
              alt=""
              className="h-full w-full object-cover"
              onError={(e) => {
                (e.target as HTMLImageElement).style.display = "none";
              }}
            />
          </div>
        ) : null}
        {article.url ? (
          <a
            href={article.url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex items-center gap-1.5 rounded border border-[#2962ff] bg-[#2962ff]/15 px-3 py-1.5 text-xs font-medium text-[#d1d4dc] hover:bg-[#2962ff]/25"
          >
            Open
            <ExternalLink className="size-3.5 shrink-0 opacity-80" aria-hidden />
          </a>
        ) : null}
      </div>
    </>
  );
}
