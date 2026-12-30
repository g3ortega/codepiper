import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatNumber } from "@/lib/formatting";
import type { AnalyticsReport } from "./analyticsReport";
import { axisProps, ChartCard, formatDay, tooltipStyle } from "./chart";

const SERIES = [
  { key: "prompt", name: "Prompt", color: "#06b6d4" },
  { key: "completion", name: "Completion", color: "#8b5cf6" },
  { key: "cacheCreation", name: "Cache Creation", color: "#f59e0b" },
  { key: "cacheRead", name: "Cache Read", color: "#10b981" },
];

export function TokenUsageChart({ data }: { data: AnalyticsReport["tokenUsage"] }) {
  return (
    <ChartCard title="Token Usage Over Time" empty={!data.length && "No token data yet"}>
      <ResponsiveContainer width="100%" height={280}>
        <AreaChart data={data}>
          <defs>
            {SERIES.map(({ key, color }) => (
              <linearGradient key={key} id={`${key}Grad`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={color} stopOpacity={0.3} />
                <stop offset="95%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" strokeOpacity={0.3} />
          <XAxis {...axisProps} dataKey="date" tickFormatter={formatDay} />
          <YAxis {...axisProps} allowDecimals={false} tickFormatter={(v) => formatNumber(v)} />
          <Tooltip
            contentStyle={tooltipStyle}
            formatter={(value) =>
              typeof value === "number" ? formatNumber(value) : String(value ?? "—")
            }
            labelFormatter={(v) => `Date: ${v}`}
          />
          {SERIES.map(({ key, name, color }) => (
            <Area
              key={key}
              type="monotone"
              dataKey={key}
              stackId="1"
              stroke={color}
              strokeWidth={2}
              fill={`url(#${key}Grad)`}
              name={name}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
      <div className="mt-3 flex flex-wrap justify-center gap-x-5 gap-y-2 text-xs">
        {SERIES.map(({ key, name, color }) => (
          <div key={key} className="flex items-center gap-1.5">
            <div className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
            <span className="text-muted-foreground">{name}</span>
          </div>
        ))}
      </div>
    </ChartCard>
  );
}
