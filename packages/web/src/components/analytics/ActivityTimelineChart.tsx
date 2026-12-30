import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AnalyticsReport } from "./analyticsReport";
import { axisProps, ChartCard, formatDay, tooltipStyle } from "./chart";

export function ActivityTimelineChart({ data }: { data: AnalyticsReport["activityTimeline"] }) {
  return (
    <ChartCard title="Activity Timeline" empty={!data.length && "No activity data yet"}>
      <ResponsiveContainer width="100%" height={280}>
        <AreaChart data={data}>
          <defs>
            <linearGradient id="userGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.3} />
              <stop offset="95%" stopColor="#06b6d4" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="assistantGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.3} />
              <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" strokeOpacity={0.3} />
          <XAxis {...axisProps} dataKey="date" tickFormatter={formatDay} />
          <YAxis {...axisProps} allowDecimals={false} />
          <Tooltip contentStyle={tooltipStyle} labelFormatter={(v) => `Date: ${v}`} />
          <Area
            type="monotone"
            dataKey="user_messages"
            name="User messages"
            stroke="#06b6d4"
            strokeWidth={2}
            fill="url(#userGrad)"
          />
          <Area
            type="monotone"
            dataKey="assistant_messages"
            name="Assistant messages"
            stroke="#8b5cf6"
            strokeWidth={2}
            fill="url(#assistantGrad)"
          />
        </AreaChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}
