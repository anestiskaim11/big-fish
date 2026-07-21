import { startOfDay, startOfWeek } from "date-fns";
import type { NewsArticle } from "@/lib/dataAdapter";
import { pickTopArticle } from "@/lib/newsGrouping";
import type { SeriesMarker, Time } from "lightweight-charts";

export type MarkerStrategy = "all" | "cluster-by-day" | "cluster-by-week";

function articleTime(a: NewsArticle): Time {
  return Math.floor(a.createdAt.getTime() / 1000) as unknown as Time;
}

function markerColor(articleId: number, selectedArticleId: number | null): string {
  if (selectedArticleId != null && articleId === selectedArticleId) return "#2962ff";
  return "#868993";
}

function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Build chart markers + map from marker `id` string to primary article id (for clicks / sidebar sync).
 */
export function buildNewsMarkers(
  articles: NewsArticle[],
  strategy: MarkerStrategy,
  selectedArticleId: number | null,
): { markers: SeriesMarker<Time>[]; markerIdToArticleId: Map<string, number> } {
  const markerIdToArticleId = new Map<string, number>();
  const markers: SeriesMarker<Time>[] = [];

  if (articles.length === 0) return { markers, markerIdToArticleId };

  if (strategy === "all") {
    for (const a of articles) {
      const mid = `a:${a.id}`;
      markerIdToArticleId.set(mid, a.id);
      markers.push({
        time: articleTime(a),
        position: "aboveBar",
        shape: "circle",
        color: markerColor(a.id, selectedArticleId),
        id: mid,
        size: 1,
      });
    }
    return { markers, markerIdToArticleId };
  }

  if (strategy === "cluster-by-day") {
    const byDay = new Map<string, NewsArticle[]>();
    for (const a of articles) {
      const k = localDayKey(startOfDay(a.createdAt));
      const arr = byDay.get(k);
      if (arr) arr.push(a);
      else byDay.set(k, [a]);
    }
    for (const [, list] of byDay) {
      const top = pickTopArticle(list);
      const mid = `d:${localDayKey(startOfDay(top.createdAt))}`;
      markerIdToArticleId.set(mid, top.id);
      markers.push({
        time: articleTime(top),
        position: "aboveBar",
        shape: "circle",
        color: markerColor(top.id, selectedArticleId),
        id: mid,
        text: list.length > 1 ? String(list.length) : "",
        size: 1,
      });
    }
    markers.sort((x, y) => (Number(x.time) || 0) - (Number(y.time) || 0));
    return { markers, markerIdToArticleId };
  }

  const byWeek = new Map<string, NewsArticle[]>();
  for (const a of articles) {
    const wk = startOfWeek(a.createdAt, { weekStartsOn: 1 });
    const k = localDayKey(wk);
    const arr = byWeek.get(k);
    if (arr) arr.push(a);
    else byWeek.set(k, [a]);
  }
  for (const [, list] of byWeek) {
    const top = pickTopArticle(list);
    const wk = startOfWeek(top.createdAt, { weekStartsOn: 1 });
    const mid = `w:${localDayKey(wk)}`;
    markerIdToArticleId.set(mid, top.id);
    markers.push({
      time: articleTime(top),
      position: "aboveBar",
      shape: "circle",
      color: markerColor(top.id, selectedArticleId),
      id: mid,
      text: list.length > 1 ? String(list.length) : "",
      size: 1,
    });
  }
  markers.sort((x, y) => (Number(x.time) || 0) - (Number(y.time) || 0));
  return { markers, markerIdToArticleId };
}
