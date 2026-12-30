import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { AnalyticsReport } from "./analyticsReport";
import { axisProps, ChartCard, tooltipStyle } from "./chart";

export function SessionsByProviderChart({ data }: { data: AnalyticsReport["sessionsByProvider"] }) {
  return (
    <ChartCard title="Sessions by Provider" empty={!data.length && "No session data yet"}>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={data}>
          <XAxis {...axisProps} dataKey="provider" />
          <YAxis {...axisProps} allowDecimals={false} />
          <Tooltip
            contentStyle={tooltipStyle}
            formatter={(value) => [`${value ?? 0} sessions`, "Count"]}
          />
          <Bar dataKey="count" fill="#8b5cf6" radius={[4, 4, 0, 0]} maxBarSize={48} />
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}
