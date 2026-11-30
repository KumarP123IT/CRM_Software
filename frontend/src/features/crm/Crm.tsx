import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, UsersRound } from "lucide-react";
import { api, type CallLog } from "@/api";
import { PageHeader, EmptyState, ErrorState, ListSkeleton } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "sonner";

const PAGE_SIZE = 50;
const EXPORT_PAGE_SIZE = 100;
const VARIABLE_FIELDS = [
  "user_name",
  "enquirer_name",
  "enquirer_phone",
  "enquiry_level",
  "enquiry_course",
  "enquiry_outcome",
  "call_summary",
];

function getVariableKeys(logs: CallLog[]) {
  const keys = new Set(VARIABLE_FIELDS);
  for (const log of logs) {
    for (const key of Object.keys(log.finalAgentVariables ?? {})) {
      keys.add(key);
    }
  }
  return [...keys];
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : formatValue(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function variableLabel(key: string): string {
  return key.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function Crm() {
  const [page, setPage] = useState(1);
  const logsQuery = useQuery({
    queryKey: ["crm-call-logs", page],
    queryFn: () => api.calls.logs({ page, pageSize: PAGE_SIZE }),
    refetchInterval: 15_000,
  });
  const logs = logsQuery.data?.items ?? [];
  const variableKeys = getVariableKeys(logs);
  const tableKeys = variableKeys.filter((key) => key !== "call_summary");

  const exportCsv = useMutation({
    mutationFn: async () => {
      const firstPage = await api.calls.logs({ page: 1, pageSize: EXPORT_PAGE_SIZE });
      const pageCount = Math.ceil(firstPage.total / EXPORT_PAGE_SIZE);
      const remainingPages = await Promise.all(
        Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) =>
          api.calls.logs({ page: index + 2, pageSize: EXPORT_PAGE_SIZE }),
        ),
      );
      return [firstPage, ...remainingPages].flatMap((result) => result.items);
    },
    onSuccess: (allLogs) => {
      const keys = getVariableKeys(allLogs);
      const rows = [
        ["call_date", ...keys],
        ...allLogs.map((log) => [log.at, ...keys.map((key) => log.finalAgentVariables?.[key])]),
      ];
      const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `crm-call-variables-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success("CRM records exported");
    },
    onError: () => toast.error("Failed to export CRM records"),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="CRM"
        description="Call enquiry details captured by your AI agent."
        actions={
          <Button
            variant="outline"
            onClick={() => exportCsv.mutate()}
            disabled={exportCsv.isPending || !logsQuery.data?.total}
          >
            <Download className="size-4" />
            Export CSV
          </Button>
        }
      />

      <Card className="p-5">
        {logsQuery.isPending ? (
          <ListSkeleton rows={5} />
        ) : logsQuery.isError ? (
          <ErrorState onRetry={() => void logsQuery.refetch()} />
        ) : logs.length === 0 ? (
          <EmptyState
            icon={UsersRound}
            title="No call records yet"
            description="Final variables from AI call logs will appear here."
            className="py-8"
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table className="min-w-[1100px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="whitespace-nowrap">Call date</TableHead>
                    {tableKeys.map((key) => (
                      <TableHead key={key} className="whitespace-nowrap">
                        {variableLabel(key)}
                      </TableHead>
                    ))}
                    <TableHead className="min-w-64">Call summary</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {logs.map((log) => {
                    const variables = log.finalAgentVariables ?? {};
                    const summary = formatValue(variables["call_summary"]);
                    return (
                      <TableRow key={log.id}>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {new Date(log.at).toLocaleString()}
                        </TableCell>
                        {tableKeys.map((key) => (
                          <TableCell key={key} className="max-w-56">
                            <span className="block truncate" title={formatValue(variables[key])}>
                              {formatValue(variables[key])}
                            </span>
                          </TableCell>
                        ))}
                        <TableCell className="max-w-md">
                          {summary === "—" ? (
                            "—"
                          ) : (
                            <details>
                              <summary className="cursor-pointer text-primary">
                                View summary
                              </summary>
                              <p className="mt-2 whitespace-normal text-sm text-muted-foreground">
                                {summary}
                              </p>
                            </details>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            {logsQuery.data && logsQuery.data.total > PAGE_SIZE && (
              <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
                <span>
                  Page {logsQuery.data.page} of{" "}
                  {Math.max(1, Math.ceil(logsQuery.data.total / logsQuery.data.pageSize))} ·{" "}
                  {logsQuery.data.total} call records
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setPage((current) => current - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page * PAGE_SIZE >= logsQuery.data.total}
                    onClick={() => setPage((current) => current + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
