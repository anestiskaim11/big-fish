import type { TimeframeKey } from "@/types/chart";

export type NewsGrouping = "flat" | "by-day-expandable" | "by-day-top" | "by-week-top";

export interface NewsDisplayConfig {
  grouping: NewsGrouping;
  showMarkers: boolean;
  markerStrategy: "all" | "cluster-by-day" | "cluster-by-week";
  fetchLimit: number;
}

export const NEWS_DISPLAY: Record<TimeframeKey, NewsDisplayConfig> = {
  "1D": { grouping: "flat", showMarkers: true, markerStrategy: "all", fetchLimit: 50 },
  "1W": { grouping: "flat", showMarkers: true, markerStrategy: "all", fetchLimit: 100 },
  "1M": {
    grouping: "by-day-expandable",
    showMarkers: true,
    markerStrategy: "cluster-by-day",
    fetchLimit: 200,
  },
  "3M": {
    grouping: "by-day-expandable",
    showMarkers: true,
    markerStrategy: "cluster-by-day",
    fetchLimit: 500,
  },
  "6M": { grouping: "by-day-top", showMarkers: true, markerStrategy: "cluster-by-day", fetchLimit: 800 },
  "1Y": { grouping: "by-day-top", showMarkers: true, markerStrategy: "cluster-by-day", fetchLimit: 1500 },
  ALL: {
    grouping: "by-week-top",
    showMarkers: true,
    markerStrategy: "cluster-by-week",
    fetchLimit: 3000,
  },
};
