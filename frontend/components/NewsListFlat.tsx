"use client";

import type { NewsArticle } from "@/lib/dataAdapter";
import { NewsItem } from "@/components/NewsItem";
import { List, type ListImperativeAPI, type RowComponentProps } from "react-window";
import { useEffect, useMemo, useRef } from "react";

const ROW = 124;

type RowData = {
  articles: NewsArticle[];
  selectedArticleId: number | null;
  onSelect: (id: number) => void;
};

function NewsRow({
  index,
  style,
  articles,
  selectedArticleId,
  onSelect,
  ariaAttributes,
}: RowComponentProps<RowData>) {
  const a = articles[index];
  if (!a) return null;
  return (
    <div style={style} className="px-1" {...ariaAttributes}>
      <NewsItem article={a} selected={selectedArticleId === a.id} onSelect={onSelect} />
    </div>
  );
}

export interface NewsListFlatProps {
  articles: NewsArticle[];
  selectedArticleId: number | null;
  onSelect: (id: number) => void;
  listHeight: number;
  /** Numeric width for the virtualized list viewport. */
  listWidth: number;
}

export function NewsListFlat({
  articles,
  selectedArticleId,
  onSelect,
  listHeight,
  listWidth,
}: NewsListFlatProps) {
  const listRef = useRef<ListImperativeAPI | null>(null);
  const rowProps = useMemo(
    () => ({ articles, selectedArticleId, onSelect }),
    [articles, selectedArticleId, onSelect],
  );

  useEffect(() => {
    if (articles.length <= 100) return;
    if (selectedArticleId == null) return;
    const idx = articles.findIndex((a) => a.id === selectedArticleId);
    if (idx < 0) return;
    listRef.current?.scrollToRow({ index: idx, align: "smart", behavior: "smooth" });
  }, [articles, selectedArticleId, listRef]);

  if (articles.length > 100) {
    return (
      <List
        listRef={listRef}
        rowCount={articles.length}
        rowHeight={ROW}
        rowComponent={NewsRow}
        rowProps={rowProps}
        overscanCount={4}
        style={{
          height: listHeight,
          width: Math.max(1, Math.floor(listWidth)),
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-0.5 overflow-y-auto px-1" style={{ maxHeight: listHeight }}>
      {articles.map((a) => (
        <NewsItem
          key={a.id}
          article={a}
          selected={selectedArticleId === a.id}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}
