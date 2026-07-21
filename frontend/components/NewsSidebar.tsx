"use client";

import type { NewsArticle } from "@/lib/dataAdapter";
import { NewsListFlat } from "@/components/NewsListFlat";
import { NewsListGrouped } from "@/components/NewsListGrouped";
import type { NewsGrouping } from "@/lib/newsDisplayConfig";
import { groupByDay, groupByWeek } from "@/lib/newsGrouping";
import { Newspaper } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export interface NewsSidebarProps {
  articles: NewsArticle[];
  grouping: NewsGrouping;
  loading: boolean;
  rangeLabel: string;
  selectedArticleId: number | null;
  onArticleSelect: (id: number) => void;
}

function SkeletonRow() {
  return (
    <div className="animate-pulse space-y-2 px-2 py-2">
      <div className="h-2 w-24 rounded bg-[#2a2e39]" />
      <div className="h-3 w-full rounded bg-[#2a2e39]" />
      <div className="h-3 w-[80%] rounded bg-[#2a2e39]" />
    </div>
  );
}

export function NewsSidebar({
  articles,
  grouping,
  loading,
  rangeLabel,
  selectedArticleId,
  onArticleSelect,
}: NewsSidebarProps) {
  const [filter, setFilter] = useState("");
  const scrollRootRef = useRef<HTMLDivElement>(null);
  const [listHeight, setListHeight] = useState(400);
  const [listWidth, setListWidth] = useState(340);

  useEffect(() => {
    const el = scrollRootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setListHeight(Math.max(120, el.clientHeight));
      setListWidth(Math.max(1, el.clientWidth));
    });
    ro.observe(el);
    setListHeight(Math.max(120, el.clientHeight));
    setListWidth(Math.max(1, el.clientWidth));
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (selectedArticleId == null) return;
    const node = document.getElementById(`news-item-${selectedArticleId}`);
    node?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selectedArticleId]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return articles;
    return articles.filter((a) => a.headline.toLowerCase().includes(q));
  }, [articles, filter]);

  const groupsDay = useMemo(() => groupByDay(filtered), [filtered]);
  const groupsWeek = useMemo(() => groupByWeek(filtered), [filtered]);

  const countLabel = `${filtered.length} article${filtered.length === 1 ? "" : "s"} · ${rangeLabel}`;

  return (
    <aside className="flex h-full min-h-0 w-[360px] shrink-0 flex-col border-l border-[#2a2e39] bg-[#1a1d27]">
      <div className="shrink-0 border-b border-[#2a2e39] px-3 py-2">
        <div className="flex items-center gap-2">
          <Newspaper className="size-4 text-[#868993]" aria-hidden />
          <span className="text-xs font-semibold tracking-wide text-[#d1d4dc]">News</span>
        </div>
        <p className="mt-1 text-[11px] text-[#868993]">{countLabel}</p>
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter headlines…"
          className="mt-2 w-full rounded border border-[#2a2e39] bg-[#131722] px-2 py-1.5 text-xs text-[#d1d4dc] placeholder:text-[#5d606b] focus:border-[#2962ff] focus:outline-none"
        />
      </div>

      <div ref={scrollRootRef} className="min-h-0 flex-1 overflow-hidden px-1 py-2">
        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <SkeletonRow key={i} />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center text-sm text-[#868993]">
            <Newspaper className="size-10 opacity-40" />
            <p>No news for this period</p>
          </div>
        ) : grouping === "flat" ? (
          <NewsListFlat
            articles={filtered}
            selectedArticleId={selectedArticleId}
            onSelect={onArticleSelect}
            listHeight={listHeight}
            listWidth={listWidth}
          />
        ) : grouping === "by-day-expandable" ? (
          <NewsListGrouped
            groups={groupsDay}
            mode="day-expandable"
            selectedArticleId={selectedArticleId}
            onSelect={onArticleSelect}
            listHeight={listHeight}
          />
        ) : grouping === "by-day-top" ? (
          <NewsListGrouped
            groups={groupsDay}
            mode="day-top"
            selectedArticleId={selectedArticleId}
            onSelect={onArticleSelect}
            listHeight={listHeight}
          />
        ) : (
          <NewsListGrouped
            groups={groupsWeek}
            mode="week-top"
            selectedArticleId={selectedArticleId}
            onSelect={onArticleSelect}
            listHeight={listHeight}
          />
        )}
      </div>
    </aside>
  );
}
