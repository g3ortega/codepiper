import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { AnalyticsReport } from "./analyticsReport";
import { axisProps, ChartCard, tooltipStyle } from "./chart";

export function ToolUsageChart({ data }: { data: AnalyticsReport["toolUsage"] }) {
  return (
    <ChartCard title="Tool Usage" empty={!data.length && "No tool usage data yet"}>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={data} layout="vertical" margin={{ left: 60 }}>
          <XAxis {...axisProps} type="number" allowDecimals={false} />
          <YAxis {...axisProps} type="category" dataKey="tool" fontSize={10} width={55} />
          <Tooltip
            contentStyle={tooltipStyle}
            formatter={(value) => [`${value ?? 0} calls`, "Usage"]}
          />
          <Bar dataKey="count" fill="#06b6d4" radius={[0, 4, 4, 0]} maxBarSize={24} />
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}
