import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PhoneCall, PhoneIncoming, PhoneOutgoing, Plus, Rocket, Trash2 } from "lucide-react";
import { api, type CallDirection, type CallLog, type CallReminder } from "@/api";
import { formatINR, timeOfDay, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PageHeader, EmptyState, ErrorState, ListSkeleton } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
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
import { toast } from "sonner";

function formatDuration(sec?: number) {
  if (sec === undefined) return "—";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function Calls() {
  const qc = useQueryClient();
  const [logOpen, setLogOpen] = useState(false);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [aiReminderOpen, setAiReminderOpen] = useState(false);

  const logsQuery = useQuery({
    queryKey: ["call-logs"],
    queryFn: () => api.calls.logs({ pageSize: 50 }),
    refetchInterval: 15_000,
  });
  const remindersQuery = useQuery({
    queryKey: ["call-reminders", "all"],
    queryFn: () => api.calls.reminders({ includeDone: true }),
  });

  const toggleReminder = useMutation({
    mutationFn: ({ id, done }: { id: string; done: boolean }) =>
      api.calls.updateReminder(id, { done }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["call-reminders"] }),
    onError: () => toast.error("Failed to update reminder"),
  });

  const removeReminder = useMutation({
    mutationFn: (id: string) => api.calls.removeReminder(id),
    onSuccess: () => {
      toast.success("Reminder deleted");
      void qc.invalidateQueries({ queryKey: ["call-reminders"] });
    },
  });

  const removeLog = useMutation({
    mutationFn: (id: string) => api.calls.removeLog(id),
    onSuccess: () => {
      toast.success("Call log deleted");
      void qc.invalidateQueries({ queryKey: ["call-logs"] });
    },
  });

  const reminders = remindersQuery.data ?? [];
  const pending = reminders.filter((r) => !r.done);
  const done = reminders.filter((r) => r.done);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Calls"
        description="Call reminders and history."
        actions={
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setReminderOpen(true)}>
              <Plus className="size-4 mr-2" />
              Reminder
            </Button>
            <Button
              variant="outline"
              onClick={() => setAiReminderOpen(true)}
              className="bg-primary/10 text-primary hover:bg-primary/20"
            >
              <Rocket className="size-4 mr-2" />
              AI Reminder
            </Button>
            <Button onClick={() => setLogOpen(true)}>
              <Plus className="size-4 mr-2" />
              Log call
            </Button>
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        {/* reminders */}
        <Card className="p-5">
          <h2 className="mb-4 text-md font-semibold">
            Reminders{" "}
            {pending.length > 0 && (
              <Badge variant="secondary" className="ml-1 text-[10px]">
                {pending.length} pending
              </Badge>
            )}
          </h2>
          {remindersQuery.isPending ? (
            <ListSkeleton rows={3} />
          ) : remindersQuery.isError ? (
            <ErrorState onRetry={() => void remindersQuery.refetch()} />
          ) : reminders.length === 0 ? (
            <EmptyState
              icon={PhoneCall}
              title="No reminders"
              description="Schedule a call reminder and it will show up here and on the dashboard."
              className="py-8"
            />
          ) : (
            <ul className="space-y-2">
              {[...pending, ...done].map((r) => (
                <ReminderRow
                  key={r.id}
                  reminder={r}
                  onToggle={(done) => toggleReminder.mutate({ id: r.id, done })}
                  onDelete={() => removeReminder.mutate(r.id)}
                />
              ))}
            </ul>
          )}
        </Card>

        {/* call logs */}
        <Card className="p-5">
          <h2 className="mb-4 text-md font-semibold">History</h2>
          {logsQuery.isPending ? (
            <ListSkeleton rows={4} />
          ) : logsQuery.isError ? (
            <ErrorState onRetry={() => void logsQuery.refetch()} />
          ) : (logsQuery.data?.items.length ?? 0) === 0 ? (
            <EmptyState
              icon={PhoneCall}
              title="No calls logged"
              description="Log a call to keep track of conversations that happened off-chat."
              className="py-8"
            />
          ) : (
            <ul className="divide-y">
              {(logsQuery.data?.items ?? []).map((l) => (
                <CallLogRow key={l.id} log={l} onDelete={() => removeLog.mutate(l.id)} />
              ))}
            </ul>
          )}
        </Card>
      </div>

      <LogCallDialog open={logOpen} onOpenChange={setLogOpen} />
      <ReminderDialog open={reminderOpen} onOpenChange={setReminderOpen} />
      <AiReminderDialog open={aiReminderOpen} onOpenChange={setAiReminderOpen} />
    </div>
  );
}

function ReminderRow({
  reminder,
  onToggle,
  onDelete,
}: {
  reminder: CallReminder;
  onToggle: (done: boolean) => void;
  onDelete: () => void;
}) {
  const overdue = !reminder.done && new Date(reminder.at).getTime() < Date.now();
  const hasWindow = reminder.windowStart && reminder.windowEnd;
  const windowLabel = hasWindow
    ? `${new Date(reminder.windowStart!).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} – ${new Date(reminder.windowEnd!).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : null;
  return (
    <li
      className={cn("flex items-start gap-3 rounded-md border p-3", reminder.done && "opacity-60")}
    >
      <Checkbox
        checked={reminder.done ?? false}
        onCheckedChange={(v) => onToggle(v === true)}
        className="mt-1"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className={cn("font-medium", reminder.done && "line-through")}>
            {reminder.contactName}
          </span>
          <span
            className={cn(
              "text-sm font-medium tabular",
              overdue ? "text-destructive" : "text-primary",
            )}
          >
            {windowLabel ?? timeOfDay(reminder.at)}
          </span>
        </div>
        <p className="text-sm text-muted-foreground">{reminder.phone}</p>
        {reminder.note && <p className="mt-0.5 text-sm text-muted-foreground">{reminder.note}</p>}
        {hasWindow && (
          <p className="mt-0.5 text-xs text-muted-foreground">
            Window: {new Date(reminder.windowStart!).toLocaleDateString()}{" "}
            {windowLabel}
          </p>
        )}
        {overdue && <p className="mt-1 text-xs text-destructive">Overdue</p>}
      </div>
      <div className="flex flex-col items-end gap-1">
        <span className="text-[10px] text-muted-foreground">{timeAgo(reminder.at)}</span>
        <button
          onClick={onDelete}
          className="text-muted-foreground hover:text-destructive"
          aria-label="Delete reminder"
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </li>
  );
}

function CallLogRow({ log, onDelete }: { log: CallLog; onDelete: () => void }) {
  const Icon = log.direction === "inbound" ? PhoneIncoming : PhoneOutgoing;
  const transcript = log.interactionTranscript ?? [];
  return (
    <li className="flex items-start gap-3 py-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="font-medium">{log.contactName ?? log.phone}</span>
          {log.callStatus && (
            <Badge
              variant={log.callStatus === "failed" ? "destructive" : "secondary"}
              className="text-[10px] font-normal capitalize"
            >
              {log.callStatus}
            </Badge>
          )}
          {log.direction && (
            <Badge variant="secondary" className="text-[10px] font-normal capitalize">
              {log.direction}
            </Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {log.phone} · {formatDuration(log.durationSec)} · {timeAgo(log.at)}
        </p>
        {log.agentPhoneNumber && (
          <p className="text-xs text-muted-foreground">Agent: {log.agentPhoneNumber}</p>
        )}
        {log.note && <p className="mt-0.5 truncate text-sm text-muted-foreground">{log.note}</p>}
        {log.recordingUrl && (
          <a
            href={log.recordingUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-0.5 inline-block text-xs text-primary hover:underline"
          >
            Call recording
          </a>
        )}
        {(transcript.length > 0 ||
          log.initialAgentVariables ||
          log.finalAgentVariables ||
          log.outputAgentVariables ||
          log.sarvamCallSid) && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-xs text-primary">Sarvam response</summary>
            <div className="mt-2 space-y-2">
              <p className="text-xs text-muted-foreground">
                {[
                  log.sarvamCallSid && `Attempt: ${log.sarvamCallSid}`,
                  log.interactionId && `Interaction: ${log.interactionId}`,
                  log.completionStatus && `Completion: ${log.completionStatus}`,
                  log.connectivityStatus && `Connection: ${log.connectivityStatus}`,
                  log.nextActionStatus && `Next action: ${log.nextActionStatus}`,
                  log.retryAttempt !== undefined && `Retry: ${log.retryAttempt}`,
                  log.campaignId && `Campaign: ${log.campaignId}`,
                  log.cohortId && `Cohort: ${log.cohortId}`,
                  log.userIdentifier && `User ID: ${log.userIdentifier}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {log.initialAgentVariables && (
                <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">
                  {`Initial variables\n${JSON.stringify(log.initialAgentVariables, null, 2)}`}
                </pre>
              )}
              {log.finalAgentVariables && (
                <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">
                  {`Final variables\n${JSON.stringify(log.finalAgentVariables, null, 2)}`}
                </pre>
              )}
              {log.outputAgentVariables && (
                <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">
                  {`Output variables\n${JSON.stringify(log.outputAgentVariables, null, 2)}`}
                </pre>
              )}
              {log.startedAt && (
                <p className="text-xs text-muted-foreground">
                  Started: {new Date(log.startedAt).toLocaleString()}
                  {log.endedAt && ` · Ended: ${new Date(log.endedAt).toLocaleString()}`}
                </p>
              )}
            </div>
            {transcript.length > 0 && (
              <ol className="mt-2 space-y-1 border-t pt-2">
                {transcript.map((turn, index) => (
                  <li key={index} className="text-xs text-muted-foreground">
                    <span className="font-medium capitalize">
                      {typeof turn.role === "string" ? turn.role : "speaker"}:
                    </span>{" "}
                    {typeof turn.en_text === "string"
                      ? turn.en_text
                      : typeof turn.text === "string"
                        ? turn.text
                        : JSON.stringify(turn)}
                  </li>
                ))}
              </ol>
            )}
          </details>
        )}
      </div>
      <button
        onClick={onDelete}
        className="text-muted-foreground hover:text-destructive"
        aria-label="Delete call log"
      >
        <Trash2 className="size-3.5" />
      </button>
    </li>
  );
}

function toLocalInput(iso?: string) {
  const d = iso ? new Date(iso) : new Date(Date.now() + 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function LogCallDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const [phone, setPhone] = useState("");
  const [direction, setDirection] = useState<CallDirection>("outbound");
  const [durationMin, setDurationMin] = useState("");
  const [note, setNote] = useState("");
  const [at, setAt] = useState(toLocalInput());

  const create = useMutation({
    mutationFn: () =>
      api.calls.log({
        phone: phone.trim(),
        direction,
        ...(durationMin ? { durationSec: Math.round(Number(durationMin) * 60) } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        at: new Date(at).toISOString(),
      }),
    onSuccess: () => {
      toast.success("Call logged");
      void qc.invalidateQueries({ queryKey: ["call-logs"] });
      onOpenChange(false);
      setPhone("");
      setNote("");
      setDurationMin("");
    },
    onError: () => toast.error("Failed to log call"),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Log a call</DialogTitle>
          <DialogDescription>Record a call that happened outside the inbox.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="call-phone">Phone number</Label>
            <Input
              id="call-phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 …"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Direction</Label>
              <Select value={direction} onValueChange={(v) => setDirection(v as CallDirection)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="outbound">Outbound</SelectItem>
                  <SelectItem value="inbound">Inbound</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="call-dur">Duration (min)</Label>
              <Input
                id="call-dur"
                type="number"
                min={0}
                value={durationMin}
                onChange={(e) => setDurationMin(e.target.value)}
                placeholder="0"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="call-at">When</Label>
            <Input
              id="call-at"
              type="datetime-local"
              value={at}
              onChange={(e) => setAt(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="call-note">Note</Label>
            <Textarea
              id="call-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What was discussed?"
              rows={2}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!phone.trim() || create.isPending}
            loading={create.isPending}
            onClick={() => create.mutate()}
          >
            Log call
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReminderDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [mode, setMode] = useState<"exact" | "window">("exact");
  const [at, setAt] = useState(toLocalInput());
  const [windowDate, setWindowDate] = useState(toLocalInput().slice(0, 10));
  const [windowStart, setWindowStart] = useState("09:00");
  const [windowEnd, setWindowEnd] = useState("10:00");

  // Keep windowEnd = windowStart + 1 hour when windowStart changes (1-hour default)
  const handleWindowStartChange = (v: string) => {
    setWindowStart(v);
    const [h, m] = v.split(":").map(Number);
    const endH = ((h ?? 0) + 1) % 24;
    setWindowEnd(`${String(endH).padStart(2, "0")}:${String(m ?? 0).padStart(2, "0")}`);
  };

  const buildAt = () => {
    if (mode === "exact") return new Date(at).toISOString();
    const start = new Date(`${windowDate}T${windowStart}:00`);
    return start.toISOString();
  };

  const buildWindow = () => {
    if (mode !== "window") return {};
    const ws = new Date(`${windowDate}T${windowStart}:00`).toISOString();
    const we = new Date(`${windowDate}T${windowEnd}:00`).toISOString();
    return { windowStart: ws, windowEnd: we };
  };

  const create = useMutation({
    mutationFn: () =>
      api.calls.addReminder({
        contactName: contactName.trim(),
        phone: phone.trim(),
        ...(note.trim() ? { note: note.trim() } : {}),
        at: buildAt(),
        ...buildWindow(),
      }),
    onSuccess: () => {
      toast.success("Reminder set");
      void qc.invalidateQueries({ queryKey: ["call-reminders"] });
      onOpenChange(false);
      setContactName("");
      setPhone("");
      setNote("");
      setMode("exact");
      setAt(toLocalInput());
      setWindowDate(toLocalInput().slice(0, 10));
      setWindowStart("09:00");
      setWindowEnd("10:00");
    },
    onError: () => toast.error("Failed to set reminder"),
  });

  const canSubmit =
    contactName.trim() &&
    phone.trim() &&
    (mode === "exact" ||
      (windowStart < windowEnd && windowDate.length > 0));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Call reminder</DialogTitle>
          <DialogDescription>
            Get reminded to call someone at a set time or within a time window.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="rem-name">Contact name</Label>
            <Input
              id="rem-name"
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="e.g. Priya Sharma"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rem-phone">Phone</Label>
            <Input
              id="rem-phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 …"
            />
          </div>

          {/* Mode toggle */}
          <div className="space-y-1.5">
            <Label>Schedule by</Label>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={mode === "exact" ? "default" : "outline"}
                onClick={() => setMode("exact")}
              >
                Exact time
              </Button>
              <Button
                type="button"
                size="sm"
                variant={mode === "window" ? "default" : "outline"}
                onClick={() => setMode("window")}
              >
                Time window (1 hr)
              </Button>
            </div>
          </div>

          {mode === "exact" ? (
            <div className="space-y-1.5">
              <Label htmlFor="rem-at">When</Label>
              <Input
                id="rem-at"
                type="datetime-local"
                value={at}
                onChange={(e) => setAt(e.target.value)}
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="rem-wdate">Date</Label>
                <Input
                  id="rem-wdate"
                  type="date"
                  value={windowDate}
                  onChange={(e) => setWindowDate(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="rem-wstart">Window start</Label>
                  <Input
                    id="rem-wstart"
                    type="time"
                    value={windowStart}
                    onChange={(e) => handleWindowStartChange(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rem-wend">Window end</Label>
                  <Input
                    id="rem-wend"
                    type="time"
                    value={windowEnd}
                    onChange={(e) => setWindowEnd(e.target.value)}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Call will be placed between {windowStart} and {windowEnd} on{" "}
                {windowDate}.
              </p>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="rem-note">Note</Label>
            <Input
              id="rem-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!canSubmit || create.isPending}
            loading={create.isPending}
            onClick={() => create.mutate()}
          >
            Set reminder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AiReminderDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [course, setCourse] = useState("");
  const [startDate, setStartDate] = useState("");
  const [campus, setCampus] = useState("");
  const [note, setNote] = useState("");
  const [mode, setMode] = useState<"exact" | "window">("exact");
  const [scheduled, setScheduled] = useState(toLocalInput());
  const [windowDate, setWindowDate] = useState(toLocalInput().slice(0, 10));
  const [windowStart, setWindowStart] = useState("09:00");
  const [windowEnd, setWindowEnd] = useState("10:00");

  const handleWindowStartChange = (v: string) => {
    setWindowStart(v);
    const [h, m] = v.split(":").map(Number);
    const endH = ((h ?? 0) + 1) % 24;
    setWindowEnd(`${String(endH).padStart(2, "0")}:${String(m ?? 0).padStart(2, "0")}`);
  };

  const buildScheduled = () => {
    if (mode === "exact") return new Date(scheduled).toISOString();
    return new Date(`${windowDate}T${windowStart}:00`).toISOString();
  };

  const buildWindow = () => {
    if (mode !== "window") return {};
    const ws = new Date(`${windowDate}T${windowStart}:00`).toISOString();
    const we = new Date(`${windowDate}T${windowEnd}:00`).toISOString();
    return { windowStart: ws, windowEnd: we };
  };

  const create = useMutation({
    mutationFn: () =>
      api.aiReminders.create({
        contactName: contactName.trim(),
        phone: phone.trim(),
        course: course.trim(),
        startDate: startDate.trim(),
        campus: campus.trim(),
        note: note.trim(),
        scheduled: buildScheduled(),
        ...buildWindow(),
        agentId: "Conversatio-35127238-e9f3",
        agentVersion: 6,
      }),
    onSuccess: () => {
      toast.success("AI reminder created");
      void qc.invalidateQueries({ queryKey: ["call-reminders"] });
      onOpenChange(false);
      setContactName("");
      setPhone("");
      setCourse("");
      setStartDate("");
      setCampus("");
      setNote("");
      setMode("exact");
      setScheduled(toLocalInput());
      setWindowDate(toLocalInput().slice(0, 10));
      setWindowStart("09:00");
      setWindowEnd("10:00");
    },
    onError: (err) => {
      console.error("AI reminder create error:", err);
      toast.error(err.message || "Failed to create AI reminder");
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>AI call reminder</DialogTitle>
          <DialogDescription>
            Schedule an AI-powered outbound call at a set time
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="ai-rem-name">Contact name</Label>
            <Input
              id="ai-rem-name"
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="e.g. Priya Sharma"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ai-rem-phone">Phone</Label>
            <Input
              id="ai-rem-phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 …"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ai-rem-course">Course</Label>
            <Input
              id="ai-rem-course"
              value={course}
              onChange={(e) => setCourse(e.target.value)}
              placeholder="e.g. Java Basics"
            />
          </div>
          <div className="space-y-1.5">
            <Label>Schedule by</Label>
            <RadioGroup
              value={mode}
              onValueChange={(v) => setMode(v as "exact" | "window")}
              className="flex gap-4"
            >
              <div className="flex items-center gap-2">
                <RadioGroupItem value="exact" id="ai-mode-exact" />
                <Label htmlFor="ai-mode-exact">Exact time</Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="window" id="ai-mode-window" />
                <Label htmlFor="ai-mode-window">Time window (1 hr)</Label>
              </div>
            </RadioGroup>
          </div>

          {mode === "exact" ? (
            <div className="space-y-1.5">
              <Label htmlFor="ai-rem-at">When</Label>
              <Input
                id="ai-rem-at"
                type="datetime-local"
                value={scheduled}
                onChange={(e) => setScheduled(e.target.value)}
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="ai-rem-wdate">Date</Label>
                <Input
                  id="ai-rem-wdate"
                  type="date"
                  value={windowDate}
                  onChange={(e) => setWindowDate(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ai-rem-wstart">Window start</Label>
                  <Input
                    id="ai-rem-wstart"
                    type="time"
                    value={windowStart}
                    onChange={(e) => handleWindowStartChange(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ai-rem-wend">Window end</Label>
                  <Input
                    id="ai-rem-wend"
                    type="time"
                    value={windowEnd}
                    onChange={(e) => setWindowEnd(e.target.value)}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Call will be placed between {windowStart} and {windowEnd} on{" "}
                {windowDate}.
              </p>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="ai-rem-campus">Campus</Label>
            <Input
              id="ai-rem-campus"
              value={campus}
              onChange={(e) => setCampus(e.target.value)}
              placeholder="e.g. Main Campus"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ai-rem-note">Note</Label>
            <Input
              id="ai-rem-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={
              !contactName.trim() ||
              !phone.trim() ||
              create.isPending
            }
            loading={create.isPending}
            onClick={() => create.mutate()}
          >
            Schedule AI call
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
