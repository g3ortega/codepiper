import { displayCost } from "@codepiper/core/src/costEstimate";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { formatNumber } from "@/lib/formatting";
import type { AnalyticsReport } from "./analyticsReport";
import { ChartCard, tooltipStyle } from "./chart";

const COLORS = ["#06b6d4", "#8b5cf6", "#10b981", "#f59e0b", "#ef4444", "#ec4899"];

export function TokensByModelChart({ data }: { data: AnalyticsReport["tokensByModel"] }) {
  const pieData = data.map((d) => ({ ...d, usedTokens: d.prompt_tokens + d.completion_tokens }));
  const total = pieData.reduce((sum, d) => sum + d.usedTokens, 0);

  return (
    <ChartCard title="Tokens by Model" empty={!data.length && "No model data yet"}>
      <div className="flex flex-col items-center gap-6 sm:flex-row">
        <ResponsiveContainer width={180} height={180}>
          <PieChart>
            <Pie
              data={pieData}
              dataKey="usedTokens"
              nameKey="model"
              cx="50%"
              cy="50%"
              innerRadius={50}
              outerRadius={80}
              strokeWidth={2}
              stroke="hsl(var(--card))"
            >
              {pieData.map((entry, idx) => (
                <Cell key={entry.model} fill={COLORS[idx % COLORS.length]} />
              ))}
            </Pie>
            <Tooltip
              contentStyle={tooltipStyle}
              formatter={(value) =>
                typeof value === "number" ? formatNumber(value) : String(value ?? "—")
              }
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="min-w-0 w-full flex-1 space-y-2.5">
          {pieData.map((item, idx) => {
            const used = item.usedTokens;
            const pct = total > 0 ? ((used / total) * 100).toFixed(1) : "0";
            return (
              <div key={item.model} className="flex items-center gap-2.5">
                <div
                  className="h-2.5 w-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: COLORS[idx % COLORS.length] }}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-mono [overflow-wrap:anywhere]">{item.model}</div>
                  <div className="text-xs text-muted-foreground">
                    {formatNumber(used)} tokens ({pct}%)
                    {item.cache_read > 0 && (
                      <span> &middot; {formatNumber(item.cache_read)} cached</span>
                    )}
                    <span> &middot; {item.requests} req</span>
                    <span>
                      {" "}
                      &middot;{" "}
                      {item.costEstimate === null
                        ? "Price unknown"
                        : displayCost(item.costEstimate)}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </ChartCard>
  );
}
