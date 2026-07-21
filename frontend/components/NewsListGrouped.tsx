"use client";

import { NewsItem } from "@/components/NewsItem";
import type { NewsGroup } from "@/lib/newsGrouping";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

export type GroupedMode = "day-expandable" | "day-top" | "week-top";

export interface NewsListGroupedProps {
  groups: NewsGroup[];
  mode: GroupedMode;
  selectedArticleId: number | null;
  onSelect: (id: number) => void;
  listHeight: number;
}

function GroupHeader({
  label,
  count,
  onOpenDetail,
  detailable,
}: {
  label: string;
  count: number;
  onOpenDetail?: () => void;
  detailable?: boolean;
}) {
  return (
    <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[#2a2e39] bg-[#1a1d27] px-2 py-1.5">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="truncate text-xs font-semibold text-[#d1d4dc]">{label}</span>
        <span className="shrink-0 rounded bg-[#2a2e39] px-1.5 py-0.5 text-[10px] font-medium text-[#868993]">
          {count}
        </span>
      </div>
      {detailable ? (
        <button
          type="button"
          onClick={onOpenDetail}
          className="shrink-0 text-[11px] text-[#2962ff] hover:underline"
        >
          View all
        </button>
      ) : null}
    </div>
  );
}

export function NewsListGrouped({
  groups,
  mode,
  selectedArticleId,
  onSelect,
  listHeight,
}: NewsListGroupedProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [detailGroup, setDetailGroup] = useState<NewsGroup | null>(null);

  const toggle = useCallback((key: string) => {
    setExpanded((e) => ({ ...e, [key]: !e[key] }));
  }, []);

  const body = useMemo(() => {
    if (mode === "day-expandable") {
      return groups.map((g) => {
        const isOpen = expanded[g.key] === true;
        const rest = g.articles.filter((a) => a.id !== g.topArticle.id);
        return (
          <div key={g.key} className="border-b border-[#2a2e39]/80">
            <GroupHeader label={g.label} count={g.articles.length} />
            <NewsItem article={g.topArticle} selected={selectedArticleId === g.topArticle.id} onSelect={onSelect} />
            {g.articles.length > 1 ? (
              <>
                <button
                  type="button"
                  onClick={() => toggle(g.key)}
                  className="flex w-full items-center gap-1 px-2 py-1 text-[11px] text-[#868993] hover:text-[#d1d4dc]"
                >
                  {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  {isOpen ? "Show less" : `${rest.length} more`}
                </button>
                {isOpen
                  ? rest.map((a) => (
                      <NewsItem
                        key={a.id}
                        article={a}
                        selected={selectedArticleId === a.id}
                        onSelect={onSelect}
                      />
                    ))
                  : null}
              </>
            ) : null}
          </div>
        );
      });
    }

    if (mode === "day-top" || mode === "week-top") {
      return groups.map((g) => (
        <div key={g.key} className="border-b border-[#2a2e39]/80">
          <GroupHeader
            label={g.label}
            count={g.articles.length}
            detailable={g.articles.length > 1}
            onOpenDetail={() => setDetailGroup(g)}
          />
          <NewsItem article={g.topArticle} selected={selectedArticleId === g.topArticle.id} onSelect={onSelect} />
        </div>
      ));
    }

    return null;
  }, [groups, mode, expanded, selectedArticleId, onSelect, toggle]);

  return (
    <>
      <div className="min-h-0 overflow-y-auto px-1" style={{ maxHeight: listHeight }}>
        {body}
      </div>
      {detailGroup ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="news-detail-title"
        >
          <div className="flex max-h-[85vh] w-full max-w-md flex-col rounded-lg border border-[#2a2e39] bg-[#1e222d] shadow-xl">
            <div className="flex items-center justify-between border-b border-[#2a2e39] px-3 py-2">
              <h2 id="news-detail-title" className="text-sm font-semibold text-[#d1d4dc]">
                {detailGroup.label}
              </h2>
              <button
                type="button"
                onClick={() => setDetailGroup(null)}
                className="rounded px-2 py-1 text-xs text-[#868993] hover:bg-[#2a2e39] hover:text-[#d1d4dc]"
              >
                Close
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {detailGroup.articles.map((a) => (
                <NewsItem
                  key={a.id}
                  article={a}
                  selected={selectedArticleId === a.id}
                  onSelect={(id) => {
                    onSelect(id);
                  }}
                />
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
