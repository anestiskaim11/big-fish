"use client";

import { useChartContainerSize } from "@/hooks/useChartContainerSize";
import { withHiddenLeadingTickMark } from "@/lib/chartTimeAxis";
import { clampTooltipPosition } from "@/lib/chartTooltip";
import { formatCurrency } from "@/lib/format";
import { equityChartTimeToUtcSeconds, nyCalendarDate, nyStartOfTodayUtcMs, nyWallTimeToUtcMs, windowToDays } from "@/lib/portfolio";
import type { AiTradingOrderRow, Candle15Row, Candle1dRow, TimeWindow } from "@/lib/types";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  TickMarkType,
  createChart,
  createSeriesMarkers,
} from "lightweight-charts";
import type { ISeriesApi, MouseEventParams, SeriesMarker, Time, UTCTimestamp } from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";

function toIntradayTime(ts: string): UTCTimestamp {
  return Math.floor(new Date(ts).getTime() / 1000) as UTCTimestamp;
}

function tradeMarkerTime(asOf: string, intraday: boolean): Time {
  if (!intraday) return asOf.slice(0, 10) as Time;
  return Math.floor(nyWallTimeToUtcMs(asOf.slice(0, 10), 9, 30) / 1000) as UTCTimestamp;
}

function timeKey(t: Time): string | number {
  if (typeof t === "number") return t;
  if (typeof t === "string") return t.slice(0, 10);
  return `${t.year}-${t.month}-${t.day}`;
}

const NYTZ = "America/New_York";

/** Align with PortfolioChart: unix seconds for lightweight-charts Time values. */
function utcSecondsFromChartTime(t: Time): number {
  if (typeof t === "number") return t;
  if (typeof t === "string") return equityChartTimeToUtcSeconds(t.length <= 10 ? t.slice(0, 10) : t);
  return Math.floor(Date.UTC(t.year, t.month - 1, t.day) / 1000);
}

function fmtNyTime(sec: number, withClock: boolean): string {
  const d = new Date(sec * 1000);
  return new Intl.DateTimeFormat(
    "en-US",
    withClock
      ? { timeZone: NYTZ, month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }
      : { timeZone: NYTZ, month: "short", day: "numeric" },
  ).format(d);
}

function formatCrosshairTime(t: Time, intraday: boolean): string {
  return fmtNyTime(utcSecondsFromChartTime(t), intraday);
}

interface OhlcVol {
  key: string | number;
  timeLabel: Time;
  groupKey: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** NY calendar yyyy-mm-dd for grouping intraday bars to same-day fills. */
function nyYmdFromUnixSec(sec: number): string {
  return nyCalendarDate(new Date(sec * 1000));
}

function barGroupKey(intraday: boolean, row: { key: string | number }): string {
  if (intraday && typeof row.key === "number") return nyYmdFromUnixSec(row.key);
  return String(row.key).slice(0, 10);
}

function tradeCalendarKey(asOf: string): string {
  return asOf.slice(0, 10);
}

const INTRADAY_CANDLE_WINDOWS: TimeWindow[] = ["1D", "5D", "1M"];

export function TickerChart({
  candles,
  candles15,
  trades,
  window,
  mode,
}: {
  candles: Candle1dRow[];
  candles15?: Candle15Row[];
  trades: AiTradingOrderRow[];
  window: TimeWindow;
  mode: "line" | "candles";
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const elRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useChartContainerSize(elRef);
  const [tooltip, setTooltip] = useState<{
    left: number;
    top: number;
    intraday: boolean;
    row: OhlcVol;
    timeStr: string;
    fills: AiTradingOrderRow[];
  } | null>(null);

  const dataset = useMemo(() => {
    const use15 = INTRADAY_CANDLE_WINDOWS.includes(window) && (candles15?.length ?? 0) > 0;
    if (use15 && candles15) {
      const startMs =
        window === "1D"
          ? nyStartOfTodayUtcMs()
          : Date.now() - windowToDays(window) * 24 * 60 * 60 * 1000;
      const rows = candles15.filter((c) => new Date(c.timestamp).getTime() >= startMs);
      const chartCandles = rows.map((c) => ({
        time: toIntradayTime(c.timestamp),
        open: Number(c.open ?? 0),
        high: Number(c.high ?? 0),
        low: Number(c.low ?? 0),
        close: Number(c.close ?? 0),
      }));
      const chartLine = rows.map((c) => ({ time: toIntradayTime(c.timestamp), value: Number(c.close ?? 0) }));
      const chartVolume = rows.map((c) => {
        const open = Number(c.open ?? 0);
        const close = Number(c.close ?? 0);
        return {
          time: toIntradayTime(c.timestamp),
          value: Number(c.volume ?? 0),
          color: close >= open ? "rgba(0,200,83,0.35)" : "rgba(255,23,68,0.35)",
        };
      });
      const ohlcv: OhlcVol[] = rows.map((c) => {
        const tm = toIntradayTime(c.timestamp);
        const open = Number(c.open ?? 0);
        const high = Number(c.high ?? 0);
        const low = Number(c.low ?? 0);
        const close = Number(c.close ?? 0);
        return {
          key: tm,
          timeLabel: tm,
          groupKey: barGroupKey(true, { key: tm }),
          open,
          high,
          low,
          close,
          volume: Number(c.volume ?? 0),
        };
      });
      return { intraday: true, chartCandles, chartLine, chartVolume, ohlcv };
    }

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - windowToDays(window));
    const iso = cutoff.toISOString().slice(0, 10);
    const daily = window === "ALL" ? candles : candles.filter((c) => c.timestamp.slice(0, 10) >= iso);
    const chartCandles = daily.map((c) => ({
      time: c.timestamp.slice(0, 10) as Time,
      open: Number(c.open ?? 0),
      high: Number(c.high ?? 0),
      low: Number(c.low ?? 0),
      close: Number(c.close ?? 0),
    }));
    const chartLine = daily.map((c) => ({ time: c.timestamp.slice(0, 10) as Time, value: Number(c.close ?? 0) }));
    const chartVolume = daily.map((c) => {
      const open = Number(c.open ?? 0);
      const close = Number(c.close ?? 0);
      const d = c.timestamp.slice(0, 10);
      return {
        time: d as Time,
        value: Number(c.volume ?? 0),
        color: close >= open ? "rgba(0,200,83,0.35)" : "rgba(255,23,68,0.35)",
      };
    });
    const ohlcv: OhlcVol[] = daily.map((c) => {
      const d = c.timestamp.slice(0, 10);
      const open = Number(c.open ?? 0);
      const high = Number(c.high ?? 0);
      const low = Number(c.low ?? 0);
      const close = Number(c.close ?? 0);
      return {
        key: d,
        timeLabel: d as Time,
        groupKey: barGroupKey(false, { key: d }),
        open,
        high,
        low,
        close,
        volume: Number(c.volume ?? 0),
      };
    });
    return { intraday: false, chartCandles, chartLine, chartVolume, ohlcv };
  }, [candles, candles15, window]);

  const fillsByCalendarKey = useMemo(() => {
    const filtered = trades.filter((t) => t.status === "filled");
    const m = new Map<string, AiTradingOrderRow[]>();
    for (const t of filtered) {
      const k = tradeCalendarKey(t.as_of);
      const arr = m.get(k) ?? [];
      arr.push(t);
      m.set(k, arr);
    }
    return m;
  }, [trades]);

  const minTimeSec = useMemo(() => {
    const first = dataset.chartCandles[0]?.time ?? dataset.chartLine[0]?.time;
    return first != null ? utcSecondsFromChartTime(first) : undefined;
  }, [dataset]);

  useEffect(() => {
    setTooltip(null);
    if (!elRef.current || width < 1 || height < 1) return;
    const { intraday, chartCandles, chartLine, chartVolume, ohlcv } = dataset;

    const baseTickMarkFormatter = (t: Time, type: TickMarkType, _locale: string) => {
      void _locale;
      return fmtNyTime(
        utcSecondsFromChartTime(t),
        intraday && (type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds),
      );
    };

    const chart = createChart(elRef.current, {
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#9ba1b0", fontSize: 12 },
      localization: {
        locale: "en-US",
        timeFormatter: (t: Time) => fmtNyTime(utcSecondsFromChartTime(t), intraday),
      },
      grid: { vertLines: { color: "rgba(42,46,61,0.5)" }, horzLines: { color: "rgba(42,46,61,0.5)" } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#636980", width: 1, style: LineStyle.Dashed },
        horzLine: { color: "#636980", width: 1, style: LineStyle.Dashed },
      },
      timeScale: {
        borderColor: "#2a2e3d",
        timeVisible: intraday,
        secondsVisible: false,
        tickMarkFormatter: withHiddenLeadingTickMark(baseTickMarkFormatter, minTimeSec),
      },
      rightPriceScale: { borderColor: "#2a2e3d" },
      width,
      height,
    });

    const volSeries = chart.addSeries(HistogramSeries, {
      color: "#636980",
      priceFormat: { type: "volume" },
      priceScaleId: "",
    });
    volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    if (chartVolume.length > 0) volSeries.setData(chartVolume);

    const series = (
      mode === "candles"
        ? chart.addSeries(CandlestickSeries, {
            upColor: "#00c853",
            downColor: "#ff1744",
            borderUpColor: "#00c853",
            borderDownColor: "#ff1744",
            wickUpColor: "#00c853",
            wickDownColor: "#ff1744",
          })
        : chart.addSeries(LineSeries, { color: "#448aff", lineWidth: 2 })
    ) as ISeriesApi<"Candlestick" | "Line">;

    series.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.22 } });

    if (mode === "candles") {
      if (chartCandles.length > 0) (series as ISeriesApi<"Candlestick">).setData(chartCandles);
    } else if (chartLine.length > 0) {
      (series as ISeriesApi<"Line">).setData(chartLine);
    }

    const markers = trades
      .filter((t) => t.status === "filled")
      .map(
        (t) =>
          ({
            time: tradeMarkerTime(t.as_of, intraday),
            position: t.side === "buy" ? "belowBar" : "aboveBar",
            color: t.side === "buy" ? "#00c853" : "#ff1744",
            shape: t.side === "buy" ? "arrowUp" : "arrowDown",
            text: `${t.side.toUpperCase()} ${t.filled_qty ?? t.qty ?? 0}`,
          }) satisfies SeriesMarker<Time>,
      );
    createSeriesMarkers(series, markers);

    const onMove = (param: MouseEventParams<Time>) => {
      if (!param.point || param.time === undefined || !wrapRef.current) {
        setTooltip(null);
        return;
      }
      const k = timeKey(param.time);
      const row =
        typeof k === "number"
          ? ohlcv.find((r) => r.key === k)
          : ohlcv.find((r) => r.key === k || String(r.key) === String(k));
      if (!row) {
        setTooltip(null);
        return;
      }
      const dayFills = [...(fillsByCalendarKey.get(row.groupKey) ?? [])].sort((a, b) =>
        String(a.as_of).localeCompare(String(b.as_of)),
      );

      const rect = wrapRef.current.getBoundingClientRect();
      const { left, top } = clampTooltipPosition(param.point, rect, { width: 240, height: 160 }, { x: 14, y: 10 });
      setTooltip({
        left,
        top,
        intraday,
        row,
        timeStr: formatCrosshairTime(row.timeLabel, intraday),
        fills: dayFills,
      });
    };

    chart.subscribeCrosshairMove(onMove);
    chart.timeScale().fitContent();

    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      chart.remove();
    };
  }, [dataset, trades, mode, fillsByCalendarKey, width, height, minTimeSec]);

  const volFmt = useMemo(() => new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }), []);
  const tick =
    tooltip &&
    tooltip.row.volume >= 1_000_000
      ? `${(tooltip.row.volume / 1_000_000).toFixed(2)}M`
      : tooltip && tooltip.row.volume >= 1_000
        ? `${(tooltip.row.volume / 1_000).toFixed(1)}K`
        : tooltip
          ? volFmt.format(tooltip.row.volume)
          : "";

  return (
    <div ref={wrapRef} className="relative min-h-0 overflow-hidden">
      <div ref={elRef} className="h-[320px] w-full md:h-[420px]" />
      {tooltip ? (
        <div
          className="pointer-events-none absolute z-10 max-w-[240px] rounded-md border border-[#2a2e3d] bg-[#1a1d28] px-2 py-1.5 text-xs shadow-lg"
          style={{ left: tooltip.left, top: tooltip.top }}
        >
          <div className="text-[#9ba1b0]">{tooltip.timeStr}</div>
          <div className="mt-1 space-y-0.5 font-mono text-[13px] text-[#e8eaed]">
            <div>O {formatCurrency(tooltip.row.open)}</div>
            <div>H {formatCurrency(tooltip.row.high)}</div>
            <div>L {formatCurrency(tooltip.row.low)}</div>
            <div>C {formatCurrency(tooltip.row.close)}</div>
            <div className="text-[#9ba1b0]">Vol {tick}</div>
          </div>
          {tooltip.fills.length > 0 ? (
            <div className="mt-2 border-t border-[#2a2e3d] pt-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#636980]">Trades</div>
              <ul className="mt-1 space-y-1.5 font-mono text-[12px] text-[#e8eaed]">
                {tooltip.fills.map((t) => {
                  const price = Number(t.filled_price ?? t.limit_price ?? 0);
                  const qty = Number(t.filled_qty ?? t.qty ?? 0);
                  const val = price * qty;
                  return (
                    <li key={t.id}>
                      <span className={t.side === "buy" ? "text-[#00c853]" : "text-[#ff1744]"}>
                        {t.side.toUpperCase()} {qty}
                      </span>{" "}
                      <span className="text-[#9ba1b0]">@ {formatCurrency(price)}</span> · {formatCurrency(val)}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
