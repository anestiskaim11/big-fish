"use client";

import { withHiddenLeadingTickMark } from "@/lib/chartTimeAxis";
import { ema, sma } from "@/lib/indicators";
import type { NewsArticle } from "@/lib/dataAdapter";
import { buildNewsMarkers, type MarkerStrategy } from "@/lib/newsMarkers";
import type { Resolution } from "@/lib/resolution";
import type { Candle, ChartType, CrosshairCandleSnapshot } from "@/types/chart";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  TickMarkType,
  createChart,
  createSeriesMarkers,
} from "lightweight-charts";
import type {
  IChartApi,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  MouseEventParams,
  Time,
} from "lightweight-charts";
import { useCallback, useEffect, useMemo, useRef } from "react";

const UP = "#26a69a";
const DOWN = "#ef5350";

export interface TradingChartProps {
  candles: Candle[];
  chartType: ChartType;
  /** Bar granularity from the data source; drives time-axis labels. */
  resolution: Resolution;
  showSma20: boolean;
  showSma50: boolean;
  showEma20: boolean;
  fitContentToken: number;
  onCrosshairMove: (snapshot: CrosshairCandleSnapshot | null) => void;
  newsArticles?: NewsArticle[];
  newsShowMarkers?: boolean;
  newsMarkerStrategy?: MarkerStrategy;
  selectedArticleId?: number | null;
  /** Bump to scroll the time scale to `scrollToArticleId` even when id unchanged. */
  scrollToArticleSignal?: number;
  scrollToArticleId?: number | null;
  /** Fired when a news series marker is clicked; `anchor` is viewport coords of the marker when available. */
  onNewsMarkerClick?: (
    articleId: number,
    anchor?: { clientX: number; clientY: number },
  ) => void;
  /** Fired when the user clicks the chart at a bar time (markers take precedence). */
  onCandleClick?: (
    candle: Candle,
    anchor?: { clientX: number; clientY: number },
  ) => void;
}

function timeToDate(time: Time): Date {
  if (typeof time === "number") return new Date(time * 1000);
  if (typeof time === "string") {
    if (time.length <= 10) return new Date(`${time}T12:00:00.000Z`);
    return new Date(time);
  }
  return new Date(Date.UTC(time.year, time.month - 1, time.day));
}

function tickMarkFormatterForResolution(resolution: Resolution) {
  const dateOnly = resolution === "1day" || resolution === "1week";
  return (time: Time, tickMarkType: TickMarkType, locale: string): string | null => {
    const d = timeToDate(time);
    if (dateOnly) {
      if (tickMarkType === TickMarkType.Year) {
        return d.toLocaleString(locale, { year: "numeric", timeZone: "UTC" });
      }
      if (tickMarkType === TickMarkType.Month) {
        return d.toLocaleString(locale, { month: "short", year: "2-digit", timeZone: "UTC" });
      }
      return d.toLocaleString(locale, { month: "numeric", day: "numeric", timeZone: "UTC" });
    }
    if (tickMarkType === TickMarkType.Time || tickMarkType === TickMarkType.TimeWithSeconds) {
      return d.toLocaleString(locale, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: "UTC",
      });
    }
    if (tickMarkType === TickMarkType.DayOfMonth) {
      return d.toLocaleString(locale, { month: "short", day: "numeric", timeZone: "UTC" });
    }
    return null;
  };
}

/**
 * Convert a Candle.date string to the Time type lightweight-charts expects:
 *  - ISO-8601 intraday (contains "T") → UTCTimestamp (Unix seconds, number)
 *  - plain date string "yyyy-mm-dd"   → passed through as-is
 */
function toChartTime(date: string): Time {
  if (date.includes("T")) {
    return Math.floor(new Date(date).getTime() / 1000) as unknown as Time;
  }
  return date as unknown as Time;
}

/**
 * Convert a lightweight-charts Time back to the string key stored in Candle.date,
 * so we can match crosshair events back to the original candle.
 */
function timeString(t: Time | undefined): string | null {
  if (t === undefined || t === null) return null;
  if (typeof t === "string") return t;
  // UTCTimestamp (number) → ISO string, matching Candle.date from Supabase
  if (typeof t === "number") return new Date(t * 1000).toISOString();
  const { year, month, day } = t;
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${year}-${m}-${d}`;
}

type MainSeries = ISeriesApi<"Candlestick"> | ISeriesApi<"Line"> | ISeriesApi<"Area">;

export function TradingChart({
  candles,
  chartType,
  resolution,
  showSma20,
  showSma50,
  showEma20,
  fitContentToken,
  onCrosshairMove,
  newsArticles = [],
  newsShowMarkers = false,
  newsMarkerStrategy = "all",
  selectedArticleId = null,
  scrollToArticleSignal = 0,
  scrollToArticleId = null,
  onNewsMarkerClick,
  onCandleClick,
}: TradingChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const mainRef = useRef<MainSeries | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const markersAttachedSeriesRef = useRef<MainSeries | null>(null);
  const markerIdMapRef = useRef(new Map<string, number>());
  const indRefs = useRef<ISeriesApi<"Line">[]>([]);
  const candlesRef = useRef(candles);
  candlesRef.current = candles;

  const onCrosshairMoveRef = useRef(onCrosshairMove);
  onCrosshairMoveRef.current = onCrosshairMove;

  const onNewsMarkerClickRef = useRef(onNewsMarkerClick);
  onNewsMarkerClickRef.current = onNewsMarkerClick;

  const onCandleClickRef = useRef(onCandleClick);
  onCandleClickRef.current = onCandleClick;

  const newsMarkersPayload = useMemo(
    () =>
      buildNewsMarkers(
        newsArticles,
        newsMarkerStrategy,
        selectedArticleId ?? null,
      ),
    [newsArticles, newsMarkerStrategy, selectedArticleId],
  );

  const closes = useMemo(() => candles.map((c) => c.close), [candles]);
  const sma20 = useMemo(() => sma(closes, 20), [closes]);
  const sma50 = useMemo(() => sma(closes, 50), [closes]);
  const ema20 = useMemo(() => ema(closes, 20), [closes]);

  const candlestickData = useMemo(
    () =>
      candles.map((c) => ({
        time: toChartTime(c.date),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    [candles]
  );

  const lineLikeData = useMemo(
    () => candles.map((c) => ({ time: toChartTime(c.date), value: c.close })),
    [candles]
  );

  const volumeData = useMemo(
    () =>
      candles.map((c) => ({
        time: toChartTime(c.date),
        value: c.volume,
        color: c.close >= c.open ? "rgba(38, 166, 154, 0.5)" : "rgba(239, 83, 80, 0.5)",
      })),
    [candles]
  );

  const linePoints = useCallback(
    (values: (number | null)[]) => {
      const out: { time: Time; value: number }[] = [];
      for (let i = 0; i < candles.length; i++) {
        const v = values[i];
        if (v != null) out.push({ time: toChartTime(candles[i].date), value: v });
      }
      return out;
    },
    [candles]
  );

  const crosshairHandler = useCallback((param: MouseEventParams) => {
    if (param.point === undefined || !param.time) {
      onCrosshairMoveRef.current(null);
      return;
    }
    const key = timeString(param.time);
    if (!key) {
      onCrosshairMoveRef.current(null);
      return;
    }
    const list = candlesRef.current;
    const c = list.find((x) => x.date === key);
    if (!c) {
      onCrosshairMoveRef.current(null);
      return;
    }
    onCrosshairMoveRef.current({
      date: c.date,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    });
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: Math.max(1, Math.floor(el.clientWidth)),
      height: Math.max(1, Math.floor(el.clientHeight)),
      layout: {
        background: { type: ColorType.Solid, color: "#131722" },
        textColor: "#868993",
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "#2a2e39" },
        horzLines: { color: "#2a2e39" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
      },
      rightPriceScale: {
        borderColor: "#2a2e39",
      },
      timeScale: {
        borderColor: "#2a2e39",
        timeVisible: resolution !== "1day" && resolution !== "1week",
        secondsVisible: false,
        tickMarkFormatter: withHiddenLeadingTickMark(tickMarkFormatterForResolution(resolution)),
      },
    });

    chartRef.current = chart;

    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
    });
    volume.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    volumeRef.current = volume;

    chart.subscribeCrosshairMove(crosshairHandler);

    const clickHandler = (param: MouseEventParams<Time>) => {
      const hi = param.hoveredInfo;
      if (hi && hi.objectKind === "series-marker") {
        const oid = hi.objectId;
        if (typeof oid !== "string") return;
        const aid = markerIdMapRef.current.get(oid);
        if (aid == null) return;
        const pt = param.point;
        const host = el;
        if (pt && host) {
          const r = host.getBoundingClientRect();
          onNewsMarkerClickRef.current?.(aid, {
            clientX: r.left + pt.x,
            clientY: r.top + pt.y,
          });
        } else {
          onNewsMarkerClickRef.current?.(aid);
        }
        return;
      }

      if (!onCandleClickRef.current) return;
      if (param.time === undefined) return;
      const key = timeString(param.time);
      if (!key) return;
      const c = candlesRef.current.find((x) => x.date === key);
      if (!c) return;
      const pt = param.point;
      if (pt && el) {
        const r = el.getBoundingClientRect();
        onCandleClickRef.current(c, {
          clientX: r.left + pt.x,
          clientY: r.top + pt.y,
        });
      } else {
        onCandleClickRef.current(c);
      }
    };
    chart.subscribeClick(clickHandler);

    const ro = new ResizeObserver(() => {
      const { width, height } = el.getBoundingClientRect();
      chart.resize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.unsubscribeCrosshairMove(crosshairHandler);
      chart.unsubscribeClick(clickHandler);
      markersPluginRef.current?.detach();
      markersPluginRef.current = null;
      markersAttachedSeriesRef.current = null;
      chart.remove();
      chartRef.current = null;
      volumeRef.current = null;
      mainRef.current = null;
      indRefs.current = [];
    };
  }, [crosshairHandler, resolution]);

  const prevFit = useRef(fitContentToken);
  const prevCandlesRef = useRef(candles);
  const prevChartType = useRef(chartType);

  useEffect(() => {
    const chart = chartRef.current;
    const volume = volumeRef.current;
    if (!chart || !volume || candles.length === 0) return;

    if (mainRef.current) {
      markersPluginRef.current?.detach();
      markersPluginRef.current = null;
      markersAttachedSeriesRef.current = null;
      chart.removeSeries(mainRef.current);
      mainRef.current = null;
    }

    if (chartType === "candlestick") {
      const s = chart.addSeries(CandlestickSeries, {
        upColor: UP,
        downColor: DOWN,
        borderVisible: false,
        wickUpColor: UP,
        wickDownColor: DOWN,
      });
      s.priceScale().applyOptions({
        scaleMargins: { top: 0.08, bottom: 0.22 },
      });
      s.setData(candlestickData);
      mainRef.current = s;
    } else if (chartType === "line") {
      const s = chart.addSeries(LineSeries, {
        color: UP,
        lineWidth: 2,
      });
      s.priceScale().applyOptions({
        scaleMargins: { top: 0.08, bottom: 0.22 },
      });
      s.setData(lineLikeData);
      mainRef.current = s;
    } else {
      const s = chart.addSeries(AreaSeries, {
        lineColor: UP,
        topColor: "rgba(38, 166, 154, 0.35)",
        bottomColor: "rgba(38, 166, 154, 0.02)",
        lineWidth: 2,
      });
      s.priceScale().applyOptions({
        scaleMargins: { top: 0.08, bottom: 0.22 },
      });
      s.setData(lineLikeData);
      mainRef.current = s;
    }

    volume.setData(volumeData);

    const shouldFit =
      prevFit.current !== fitContentToken ||
      prevCandlesRef.current !== candles ||
      prevChartType.current !== chartType;

    prevFit.current = fitContentToken;
    prevCandlesRef.current = candles;
    prevChartType.current = chartType;

    if (shouldFit) {
      chart.timeScale().fitContent();
    }
  }, [
    candlestickData,
    candles,
    chartType,
    fitContentToken,
    lineLikeData,
    volumeData,
  ]);

  useEffect(() => {
    const chart = chartRef.current;
    const series = mainRef.current;
    if (!chart || !series) return;

    if (!newsShowMarkers || newsArticles.length === 0) {
      markersPluginRef.current?.setMarkers([]);
      markerIdMapRef.current.clear();
      return;
    }

    if (markersPluginRef.current == null || markersAttachedSeriesRef.current !== series) {
      markersPluginRef.current?.detach();
      const api = createSeriesMarkers(series, []);
      markersPluginRef.current = api;
      markersAttachedSeriesRef.current = series;
    }

    markerIdMapRef.current = newsMarkersPayload.markerIdToArticleId;
    markersPluginRef.current.setMarkers(newsMarkersPayload.markers);
  }, [
    newsShowMarkers,
    newsArticles.length,
    newsMarkersPayload,
    candlestickData,
    lineLikeData,
    chartType,
    candles.length,
  ]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || scrollToArticleId == null) return;
    const art = newsArticles.find((a) => a.id === scrollToArticleId);
    if (!art) return;
    const center = Math.floor(art.createdAt.getTime() / 1000);
    const span = 86400 * 2;
    chart.timeScale().setVisibleRange({
      from: (center - span) as Time,
      to: (center + span) as Time,
    });
  }, [scrollToArticleId, scrollToArticleSignal, newsArticles]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || candles.length === 0) return;

    indRefs.current.forEach((s) => chart.removeSeries(s));
    indRefs.current = [];

    if (showSma20) {
      const s = chart.addSeries(LineSeries, {
        color: "#2962ff",
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      s.setData(linePoints(sma20));
      indRefs.current.push(s);
    }
    if (showSma50) {
      const s = chart.addSeries(LineSeries, {
        color: "#ff9800",
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      s.setData(linePoints(sma50));
      indRefs.current.push(s);
    }
    if (showEma20) {
      const s = chart.addSeries(LineSeries, {
        color: "#e040fb",
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      s.setData(linePoints(ema20));
      indRefs.current.push(s);
    }
  }, [candles.length, ema20, linePoints, showEma20, showSma20, showSma50, sma20, sma50]);

  return <div ref={containerRef} className="h-full w-full min-h-[320px]" />;
}
