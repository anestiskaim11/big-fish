"use client";

import type { NewsArticle } from "@/lib/dataAdapter";
import { formatDistanceToNow } from "date-fns";

export interface NewsItemProps {
  article: NewsArticle;
  selected: boolean;
  onSelect: (id: number) => void;
}

function sourceLine(a: NewsArticle): string {
  const src = a.source?.trim() || "News";
  const rel = formatDistanceToNow(a.createdAt, { addSuffix: true });
  return `${src} · ${rel}`;
}

export function NewsItem({ article, selected, onSelect }: NewsItemProps) {
  const open = () => {
    onSelect(article.id);
    if (article.url) {
      window.open(article.url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <button
      type="button"
      id={`news-item-${article.id}`}
      onClick={open}
      className={`flex w-full gap-3 rounded-md border border-transparent px-2 py-2 text-left transition-colors hover:bg-[#252932] ${
        selected ? "border-l-2 border-l-[#2962ff] bg-[#22262f]" : ""
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="text-[11px] text-[#868993]">{sourceLine(article)}</div>
        <div className="mt-0.5 line-clamp-2 text-sm font-medium leading-snug text-[#d1d4dc]">
          {article.headline}
        </div>
        {article.summary ? (
          <div className="mt-1 line-clamp-3 text-xs leading-relaxed text-[#9aa0ab]">{article.summary}</div>
        ) : null}
      </div>
      {article.imageUrl ? (
        <div className="relative h-[60px] w-[60px] shrink-0 overflow-hidden rounded bg-[#2a2e39]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={article.imageUrl}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover"
            onError={(e) => {
              (e.target as HTMLImageElement).style.display = "none";
            }}
          />
        </div>
      ) : null}
    </button>
  );
}
