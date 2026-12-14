import React, { useMemo, useState } from 'react';
import type { EquityCurvePoint } from './types';
import { eventTypeLabel, formatInr, formatPct } from './engine';

interface EquityCurveChartProps {
  points: EquityCurvePoint[];
  startingCapital: number;
  maxDrawdownPct: number;
  onSelectTradeId?: (tradeId: string) => void;
}

export const EquityCurveChart: React.FC<EquityCurveChartProps> = ({
  points,
  startingCapital,
  maxDrawdownPct,
  onSelectTradeId,
}) => {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const chart = useMemo(() => {
    const width = 920;
    const height = 240;
    const padLeft = 74;
    const padRight = 22;
    const padTop = 20;
    const padBottom = 34;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const allEquities = [startingCapital, ...points.map((p) => p.equity)];
    const minEq = Math.min(...allEquities);
    const maxEq = Math.max(...allEquities);
    const range = Math.max(1, maxEq - minEq);
    const paddedMin = minEq - range * 0.08;
    const paddedMax = maxEq + range * 0.1;
    const paddedRange = Math.max(1, paddedMax - paddedMin);

    const totalSteps = Math.max(1, points.length);
    const xAt = (step: number) => padLeft + (step / totalSteps) * plotW;
    const yAt = (eq: number) => padTop + (1 - (eq - paddedMin) / paddedRange) * plotH;

    const coords = [
      { x: xAt(0), y: yAt(startingCapital), point: null as EquityCurvePoint | null, equity: startingCapital },
      ...points.map((pt, i) => ({
        x: xAt(i + 1),
        y: yAt(pt.equity),
        point: pt,
        equity: pt.equity,
      })),
    ];

    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const baseY = padTop + plotH;
    const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L ${coords[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`;

    const yTicks = [0, 0.33, 0.66, 1].map((t) => {
      const val = paddedMin + t * paddedRange;
      return { val, y: yAt(val) };
    });

    const baselineY = yAt(startingCapital);

    // Pick up to 5 evenly spaced x-axis labels
    const xLabels: Array<{ x: number; label: string }> = [];
    if (points.length > 0) {
      const labelStep = Math.max(1, Math.floor(points.length / 5));
      for (let i = 0; i < points.length; i += labelStep) {
        xLabels.push({ x: xAt(i + 1), label: points[i].date.slice(0, 7) });
      }
      const last = points[points.length - 1];
      if (!xLabels.some((l) => l.label === last.date.slice(0, 7))) {
        xLabels.push({ x: xAt(points.length), label: last.date.slice(0, 7) });
      }
    }

    return {
      width,
      height,
      padLeft,
      padRight,
      padTop,
      plotW,
      plotH,
      baseY,
      baselineY,
      coords,
      linePath,
      areaPath,
      yTicks,
      xLabels,
    };
  }, [points, startingCapital]);

  const activePoint =
    hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex < points.length
      ? points[hoveredIndex]
      : points.length > 0
        ? points[points.length - 1]
        : null;

  const isOverallPositive =
    points.length === 0 ? true : points[points.length - 1].cumulativeNetPnl >= 0;

  if (points.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-6 text-center text-sm text-slate-500 dark:text-slate-400">
        Selected filter me koi PASS trade nahi hai — equity curve dekhne ke liye PASS trades include karein.
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-3">
      {/* Header & Live Hover Readout */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Cumulative Equity Curve (After 0.45% Cost & 20.8% STCG Tax)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            Starting Capital {formatInr(startingCapital)} · {points.length} Executed PASS Trades · Max Drawdown{' '}
            <span className="font-semibold text-amber-700 dark:text-amber-400">
              {formatPct(-maxDrawdownPct)}
            </span>
          </p>
        </div>

        {activePoint && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
            <span className="font-mono font-semibold text-slate-900 dark:text-white">
              {activePoint.symbol}
            </span>
            <span aria-hidden="true">·</span>
            <span>{eventTypeLabel(activePoint.eventType)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{activePoint.date}</span>
            <span aria-hidden="true">·</span>
            <span
              className={`font-semibold ${
                activePoint.tradeNetPnl >= 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
              }`}
            >
              Trade {formatInr(activePoint.tradeNetPnl, true)}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-slate-900 dark:text-white">
              Equity {formatInr(activePoint.equity)}
            </span>
          </div>
        )}
      </div>

      {/* Responsive SVG Plot */}
      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${chart.width} ${chart.height}`}
          className="w-full min-w-[540px] h-[220px] sm:h-[240px] select-none"
          role="img"
          aria-label="Cumulative equity curve chart"
          onMouseLeave={() => setHoveredIndex(null)}
        >
          <defs>
            <linearGradient id="eventEqFill" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor={isOverallPositive ? '#16A34A' : '#DC2626'}
                stopOpacity="0.22"
              />
              <stop
                offset="100%"
                stopColor={isOverallPositive ? '#16A34A' : '#DC2626'}
                stopOpacity="0.01"
              />
            </linearGradient>
          </defs>

          {/* Horizontal gridlines + Y labels */}
          {chart.yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={chart.padLeft}
                y1={tick.y}
                x2={chart.width - chart.padRight}
                y2={tick.y}
                stroke="currentColor"
                className="text-slate-200 dark:text-slate-800"
                strokeWidth="1"
              />
              <text
                x={chart.padLeft - 8}
                y={tick.y + 4}
                textAnchor="end"
                className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono"
              >
                {formatInr(tick.val)}
              </text>
            </g>
          ))}

          {/* Starting capital dashed baseline */}
          <line
            x1={chart.padLeft}
            y1={chart.baselineY}
            x2={chart.width - chart.padRight}
            y2={chart.baselineY}
            stroke="currentColor"
            className="text-slate-400 dark:text-slate-600"
            strokeDasharray="4 4"
            strokeWidth="1"
          />

          {/* Area fill & main equity line */}
          <path d={chart.areaPath} fill="url(#eventEqFill)" />
          <path
            d={chart.linePath}
            fill="none"
            stroke={isOverallPositive ? '#16A34A' : '#DC2626'}
            strokeWidth="2.25"
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* X-axis dates */}
          {chart.xLabels.map((lbl, idx) => (
            <text
              key={idx}
              x={lbl.x}
              y={chart.height - 10}
              textAnchor="middle"
              className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono"
            >
              {lbl.label}
            </text>
          ))}

          {/* Interactive trade points */}
          {chart.coords.slice(1).map((coord, idx) => {
            const pt = coord.point!;
            const isHovered = hoveredIndex === idx;
            const isWin = pt.tradeNetPnl >= 0;
            return (
              <g
                key={pt.tradeId}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIndex(idx)}
                onClick={() => onSelectTradeId?.(pt.tradeId)}
              >
                {isHovered && (
                  <line
                    x1={coord.x}
                    y1={chart.padTop}
                    x2={coord.x}
                    y2={chart.baseY}
                    stroke="currentColor"
                    className="text-slate-300 dark:text-slate-600"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                )}
                <circle cx={coord.x} cy={coord.y} r="10" fill="transparent" />
                <circle
                  cx={coord.x}
                  cy={coord.y}
                  r={isHovered ? 5 : 3.2}
                  fill={isWin ? '#16A34A' : '#DC2626'}
                  stroke="#FFFFFF"
                  strokeWidth={isHovered ? 2 : 1.2}
                />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
