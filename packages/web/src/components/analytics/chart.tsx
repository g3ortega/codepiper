import type { ReactNode } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const axisProps = {
  stroke: "hsl(var(--muted-foreground))",
  fontSize: 11,
  tickLine: false,
  axisLine: false,
};

export const tooltipStyle = {
  backgroundColor: "hsl(var(--card))",
  border: "1px solid hsl(var(--border))",
  borderRadius: "8px",
  fontSize: "12px",
  color: "hsl(var(--foreground))",
};

export function formatDay(date: string): string {
  const d = new Date(date);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

interface ChartCardProps {
  title: string;
  /** What to show in place of the chart when there is no data. */
  empty: string | false;
  children: ReactNode;
}

export function ChartCard({ title, empty, children }: ChartCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {empty ? (
          <div className="flex h-28 items-center justify-center text-sm text-muted-foreground">
            {empty}
          </div>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}
