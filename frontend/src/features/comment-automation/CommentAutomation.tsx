import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  Instagram,
  MessageCircleReply,
  MinusCircle,
  Pencil,
  Plus,
  Trash2,
  TrendingUp,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  type CommentAction,
  type CommentAutomationEvent,
  type CommentEventStatus,
  type CommentRule,
  type CreateCommentRuleInput,
  type Inbox,
  type UpdateCommentRuleInput,
} from "@/api";
import { cn } from "@/lib/utils";
import { timeAgo } from "@/lib/format";
import {
  EmptyState,
  ErrorState,
  Guarded,
  ListSkeleton,
  LiveBadge,
  PageHeader,
} from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const ACTION_META: Record<CommentAction, { label: string; description: string }> = {
  comment_reply: {
    label: "Reply to comment",
    description: "Posts a public reply under their comment on Instagram.",
  },
  ig_dm: {
    label: "Instagram DM",
    description: "Sends the commenter a private Instagram message.",
  },
  whatsapp: {
    label: "WhatsApp message",
    description:
      "Messages them on WhatsApp — only if they're a known contact with a WhatsApp identity.",
  },
};

const STATUS_META: Record<CommentEventStatus, { label: string; className: string }> = {
  sent: { label: "Sent", className: "border-success/40 bg-success-soft text-success" },
  failed: {
    label: "Failed",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
  skipped: {
    label: "Skipped",
    className: "border-border bg-muted text-muted-foreground",
  },
};

export function CommentAutomation() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<CommentRule | "new" | null>(null);
  const [eventStatus, setEventStatus] = useState<"all" | CommentEventStatus>("all");
  const [eventPage, setEventPage] = useState(1);

  const rulesQ = useQuery({
    queryKey: ["comment-rules"],
    queryFn: () => api.commentAutomation.rules(),
    refetchInterval: 30_000,
  });
  const statsQ = useQuery({
    queryKey: ["comment-automation-stats"],
    queryFn: () => api.commentAutomation.stats(),
    refetchInterval: 30_000,
  });
  const eventsQ = useQuery({
    queryKey: ["comment-events", { status: eventStatus, page: eventPage }],
    queryFn: () =>
      api.commentAutomation.events({
        status: eventStatus === "all" ? undefined : eventStatus,
        page: eventPage,
        pageSize: 20,
      }),
    refetchInterval: 15_000,
  });
  const inboxesQ = useQuery({
    queryKey: ["inboxes"],
    queryFn: () => api.inboxes.list(),
    staleTime: 60_000,
  });

  const igConnected = (inboxesQ.data?.items ?? []).some(
    (i) => i.type === "instagram" && i.status === "connected",
  );

  const toggle = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      api.commentAutomation.updateRule(id, { active }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["comment-rules"] }),
    onError: () => toast.error("Couldn't update rule"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.commentAutomation.removeRule(id),
    onSuccess: () => {
      toast.success("Rule deleted");
      void qc.invalidateQueries({ queryKey: ["comment-rules"] });
      void qc.invalidateQueries({ queryKey: ["comment-automation-stats"] });
    },
    onError: () => toast.error("Couldn't delete rule"),
  });

  const rules = rulesQ.data ?? [];
  const stats = statsQ.data;
  const events = eventsQ.data;
  const eventPages = events ? Math.max(1, Math.ceil(events.total / events.pageSize)) : 1;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Comment Automation"
        description="Auto-reply to Instagram comments — publicly, via DM, or on WhatsApp."
        actions={
          <>
            <LiveBadge updatedAt={eventsQ.dataUpdatedAt} />
            <Guarded perm="settings.manage">
              <Button onClick={() => setEditing("new")}>
                <Plus className="mr-2 size-4" />
                New rule
              </Button>
            </Guarded>
          </>
        }
      />

      {!igConnected && inboxesQ.isSuccess && (
        <Card className="flex items-start gap-3 border-info/40 bg-info-soft p-4">
          <Instagram className="mt-0.5 size-5 shrink-0 text-info" />
          <div className="text-sm">
            <p className="font-medium">Connect an Instagram account first</p>
            <p className="mt-0.5 text-muted-foreground">
              Add an Instagram channel in{" "}
              <a href="/settings" className="text-primary underline">
                Settings → Channels
              </a>{" "}
              and subscribe the Meta webhook to <code>comments</code> and <code>messages</code>{" "}
              fields for comment automation to fire.
            </p>
          </div>
        </Card>
      )}

      {stats && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            icon={Zap}
            label="Active rules"
            value={stats.activeRules}
            hint={`${stats.rules} total`}
          />
          <StatTile
            icon={MessageCircleReply}
            label="Comments · 24h"
            value={stats.events24h}
            hint={`${stats.skipped} skipped`}
          />
          <StatTile icon={CheckCircle2} label="Replies sent" value={stats.sent} />
          <StatTile
            icon={AlertCircle}
            label="Failed"
            value={stats.failed}
            tone={stats.failed > 0 ? "destructive" : undefined}
          />
        </div>
      )}

      {/* ---------- rules ---------- */}
      <section className="space-y-3">
        <h2 className="text-md font-semibold">Rules</h2>
        {rulesQ.isPending ? (
          <ListSkeleton rows={3} />
        ) : rulesQ.isError ? (
          <ErrorState onRetry={() => void rulesQ.refetch()} />
        ) : rules.length === 0 ? (
          <EmptyState
            icon={MessageCircleReply}
            title="No automation rules yet"
            description="Create a rule to auto-reply when a comment contains a keyword — e.g. “price” → send your price list."
            action={
              <Guarded perm="settings.manage">
                <Button onClick={() => setEditing("new")}>
                  <Plus className="mr-2 size-4" />
                  New rule
                </Button>
              </Guarded>
            }
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {rules.map((r) => (
              <RuleCard
                key={r.id}
                rule={r}
                waAccounts={(inboxesQ.data?.items ?? []).filter(
                  (i: Inbox) => i.type === "whatsapp" && i.status === "connected",
                )}
                onEdit={() => setEditing(r)}
                onToggle={(active) => toggle.mutate({ id: r.id, active })}
                onDelete={() => remove.mutate(r.id)}
              />
            ))}
          </div>
        )}
      </section>

      {/* ---------- events ---------- */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-md font-semibold">Recent activity</h2>
          <Select
            value={eventStatus}
            onValueChange={(v) => {
              setEventStatus(v as "all" | CommentEventStatus);
              setEventPage(1);
            }}
          >
            <SelectTrigger className="h-8 w-[130px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="sent">Sent</SelectItem>
              <SelectItem value="failed">Failed</SelectItem>
              <SelectItem value="skipped">Skipped</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Card className="overflow-hidden">
          {eventsQ.isPending ? (
            <div className="p-4">
              <ListSkeleton rows={4} />
            </div>
          ) : eventsQ.isError ? (
            <ErrorState onRetry={() => void eventsQ.refetch()} />
          ) : !events || events.items.length === 0 ? (
            <EmptyState
              icon={TrendingUp}
              title="No comment activity yet"
              description="Matched and unmatched comments will show up here as they arrive."
              className="py-10"
            />
          ) : (
            <>
              <ul className="divide-y">
                {events.items.map((e) => (
                  <EventRow key={e.id} event={e} rules={rules} />
                ))}
              </ul>
              {eventPages > 1 && (
                <div className="flex items-center justify-between border-t px-4 py-2 text-sm text-muted-foreground">
                  <span>
                    Page {eventPage} of {eventPages}
                  </span>
                  <div className="flex gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={eventPage <= 1}
                      onClick={() => setEventPage((p) => p - 1)}
                    >
                      Prev
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={eventPage >= eventPages}
                      onClick={() => setEventPage((p) => p + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </Card>
      </section>

      {editing && (
        <RuleDialog
          rule={editing === "new" ? null : editing}
          waAccounts={(inboxesQ.data?.items ?? []).filter(
            (i: Inbox) => i.type === "whatsapp" && i.status === "connected",
          )}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/* ---------------- pieces ---------------- */

function StatTile({
  icon: Icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: typeof Zap;
  label: string;
  value: number;
  hint?: string | undefined;
  tone?: "destructive" | undefined;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon className={cn("size-4", tone === "destructive" && "text-destructive")} />
        {label}
      </div>
      <p
        className={cn(
          "mt-1 text-2xl font-bold tabular",
          tone === "destructive" && "text-destructive",
        )}
      >
        {value}
      </p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}

function RuleCard({
  rule,
  waAccounts,
  onEdit,
  onToggle,
  onDelete,
}: {
  rule: CommentRule;
  waAccounts: Inbox[];
  onEdit: () => void;
  onToggle: (active: boolean) => void;
  onDelete: () => void;
}) {
  const meta = ACTION_META[rule.action];
  const waName =
    rule.action === "whatsapp"
      ? (waAccounts.find((a) => a.id === rule.channelAccountId)?.name ??
        (rule.channelAccountId ? "Selected account" : "Auto (first connected)"))
      : null;
  return (
    <Card className={cn("flex flex-col p-5", !rule.active && "opacity-60")}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{rule.name || "Untitled rule"}</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {rule.keywords.map((k) => (
              <Badge key={k} variant="secondary" className="text-[10px] font-normal">
                {k}
              </Badge>
            ))}
          </div>
        </div>
        <Switch
          checked={rule.active}
          onCheckedChange={onToggle}
          aria-label={`Toggle ${rule.name || "rule"}`}
        />
      </div>
      <p className="mt-3 line-clamp-2 text-sm text-muted-foreground">“{rule.response}”</p>
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <Badge variant="outline" className="text-[10px] font-normal">
          {meta.label}
        </Badge>
        {waName && <span>via {waName}</span>}
        <span className="ml-auto inline-flex items-center gap-1">
          <Zap className="size-3" />
          {rule.triggered} fired · {rule.eventCount} events
        </span>
      </div>
      <div className="mt-4 flex items-center justify-end gap-2 border-t pt-3">
        <button onClick={onEdit} className="text-xs text-muted-foreground hover:text-foreground">
          <Pencil className="mr-1 inline size-3" />
          Edit
        </button>
        <Guarded perm="settings.manage">
          <button
            onClick={onDelete}
            className="p-1 text-muted-foreground hover:text-destructive"
            aria-label={`Delete ${rule.name || "rule"}`}
          >
            <Trash2 className="size-3.5" />
          </button>
        </Guarded>
      </div>
    </Card>
  );
}

function EventRow({ event, rules }: { event: CommentAutomationEvent; rules: CommentRule[] }) {
  const status = STATUS_META[event.status];
  const ruleName = event.ruleId ? rules.find((r) => r.id === event.ruleId)?.name : null;
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span
        className={cn(
          "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border",
          status.className,
        )}
      >
        {event.status === "sent" ? (
          <CheckCircle2 className="size-3.5" />
        ) : event.status === "failed" ? (
          <AlertCircle className="size-3.5" />
        ) : (
          <MinusCircle className="size-3.5" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          <span className="font-medium">
            {event.authorUsername ? `@${event.authorUsername}` : "Unknown user"}
          </span>
          {ruleName && <span className="text-muted-foreground">via “{ruleName}”</span>}
          {event.matchedKeyword && (
            <Badge variant="secondary" className="text-[10px] font-normal">
              “{event.matchedKeyword}”
            </Badge>
          )}
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">
            {timeAgo(event.createdAt)}
          </span>
        </div>
        <p className="mt-0.5 truncate text-sm text-muted-foreground">{event.text}</p>
        {event.error && event.status === "failed" && (
          <p className="mt-0.5 truncate text-xs text-destructive" title={event.error}>
            {event.error}
          </p>
        )}
        {event.status === "skipped" && (
          <p className="mt-0.5 text-xs text-muted-foreground">
            {event.error === "no_matching_rule" ? "No rule matched" : event.error}
          </p>
        )}
      </div>
      <Badge variant="outline" className={cn("shrink-0 text-[10px] font-normal", status.className)}>
        {status.label}
        {event.action
          ? ` · ${ACTION_META[event.action as CommentAction]?.label ?? event.action}`
          : ""}
      </Badge>
    </li>
  );
}

function RuleDialog({
  rule,
  waAccounts,
  onClose,
}: {
  rule: CommentRule | null;
  waAccounts: Inbox[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(rule?.name ?? "");
  const [keywords, setKeywords] = useState(rule?.keywords.join(", ") ?? "");
  const [action, setAction] = useState<CommentAction>(rule?.action ?? "comment_reply");
  const [response, setResponse] = useState(rule?.response ?? "");
  const [waAccountId, setWaAccountId] = useState(rule?.channelAccountId ?? "auto");
  const [active, setActive] = useState(rule?.active ?? true);

  const keywordList = keywords
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);

  const save = useMutation({
    mutationFn: async () => {
      const input: CreateCommentRuleInput = {
        name: name.trim(),
        keywords: keywordList,
        action,
        response: response.trim(),
        channelAccountId: action === "whatsapp" && waAccountId !== "auto" ? waAccountId : null,
        active,
      };
      if (rule) {
        const update: UpdateCommentRuleInput = input;
        return api.commentAutomation.updateRule(rule.id, update);
      }
      return api.commentAutomation.createRule(input);
    },
    onSuccess: () => {
      toast.success(rule ? "Rule updated" : "Rule created");
      void qc.invalidateQueries({ queryKey: ["comment-rules"] });
      void qc.invalidateQueries({ queryKey: ["comment-automation-stats"] });
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't save rule"),
  });

  const canSubmit = keywordList.length > 0 && response.trim().length > 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{rule ? "Edit rule" : "New comment rule"}</DialogTitle>
          <DialogDescription>
            When an Instagram comment matches a keyword, the chosen action runs automatically.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="rule-name">Name (optional)</Label>
            <Input
              id="rule-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Price enquiries"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rule-keywords">Keywords</Label>
            <Input
              id="rule-keywords"
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder="price, cost, rate, how much"
            />
            <p className="text-xs text-muted-foreground">
              Comma-separated — a comment matching any keyword fires the rule.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label>Action</Label>
            <Select value={action} onValueChange={(v) => setAction(v as CommentAction)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(ACTION_META) as CommentAction[]).map((a) => (
                  <SelectItem key={a} value={a}>
                    <span className="flex flex-col items-start">
                      <span>{ACTION_META[a].label}</span>
                      <span className="text-xs text-muted-foreground">
                        {ACTION_META[a].description}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {action === "whatsapp" && (
            <div className="space-y-1.5">
              <Label>WhatsApp account</Label>
              <Select value={waAccountId} onValueChange={setWaAccountId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Auto — first connected account</SelectItem>
                  {waAccounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                      {a.phoneNumber ? ` · ${a.phoneNumber}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {waAccounts.length === 0 && (
                <p className="text-xs text-warning">
                  No WhatsApp channel connected — connect one in Settings → Channels first.
                </p>
              )}
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="rule-response">Response message</Label>
            <Textarea
              id="rule-response"
              value={response}
              onChange={(e) => setResponse(e.target.value)}
              rows={4}
              placeholder="Thanks for your interest! Check our price list at…"
            />
          </div>
          <div className="flex items-center gap-3">
            <Switch id="rule-active" checked={active} onCheckedChange={setActive} />
            <Label htmlFor="rule-active">Active</Label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!canSubmit || save.isPending}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            {rule ? "Save" : "Create rule"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
