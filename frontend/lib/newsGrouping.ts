import { format, startOfDay, startOfWeek } from "date-fns";
import type { NewsArticle } from "@/lib/dataAdapter";

export interface NewsGroup {
  /** Stable key: local calendar `yyyy-MM-dd` or week start `yyyy-MM-dd` */
  key: string;
  label: string;
  date: Date;
  articles: NewsArticle[];
  topArticle: NewsArticle;
}

/**
 * v1 heuristic: prefer longer summaries (more substance than headline-only wires),
 * then newest. Replace with engagement-based ranking when data exists.
 */
export function pickTopArticle(articles: NewsArticle[]): NewsArticle {
  if (articles.length === 1) return articles[0];
  return [...articles].sort((a, b) => {
    const la = a.summary?.length ?? 0;
    const lb = b.summary?.length ?? 0;
    if (lb !== la) return lb - la;
    return b.createdAt.getTime() - a.createdAt.getTime();
  })[0];
}

function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Calendar day groups in the user's local timezone, newest days first. */
export function groupByDay(articles: NewsArticle[]): NewsGroup[] {
  const map = new Map<string, NewsArticle[]>();
  const sorted = [...articles].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  for (const a of sorted) {
    const k = localDayKey(startOfDay(a.createdAt));
    const arr = map.get(k);
    if (arr) arr.push(a);
    else map.set(k, [a]);
  }
  const keys = [...map.keys()].sort((x, y) => y.localeCompare(x));
  return keys.map((key) => {
    const list = map.get(key)!;
    const top = pickTopArticle(list);
    const d = startOfDay(top.createdAt);
    return {
      key,
      label: format(d, "MMM d, yyyy"),
      date: d,
      articles: list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      topArticle: top,
    };
  });
}

/** Monday-start weeks in local timezone, newest weeks first. */
export function groupByWeek(articles: NewsArticle[]): NewsGroup[] {
  const map = new Map<string, NewsArticle[]>();
  const sorted = [...articles].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  for (const a of sorted) {
    const wk = startOfWeek(a.createdAt, { weekStartsOn: 1 });
    const k = localDayKey(wk);
    const arr = map.get(k);
    if (arr) arr.push(a);
    else map.set(k, [a]);
  }
  const keys = [...map.keys()].sort((x, y) => y.localeCompare(x));
  return keys.map((key) => {
    const list = map.get(key)!;
    const top = pickTopArticle(list);
    const weekStart = startOfWeek(top.createdAt, { weekStartsOn: 1 });
    return {
      key,
      label: `Week of ${format(weekStart, "MMM d, yyyy")}`,
      date: weekStart,
      articles: list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      topArticle: top,
    };
  });
}
