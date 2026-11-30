import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Phone, Plus, RefreshCw, Trash2 } from "lucide-react";
import {
  api,
  type AddAgentProviderInput,
  type AgentProvider,
  type AgentProviderConnection,
  type ProviderAgent,
} from "@/api";
import { PageHeader, EmptyState, ErrorState, ListSkeleton, Guarded } from "@/components/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";

const providerLabels: Record<AgentProvider, string> = {
  sarvam: "Sarvam",
  elevenlabs: "ElevenLabs",
};

function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function Agents() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [providerFilter, setProviderFilter] = useState<AgentProvider | "all">("elevenlabs");
  const queryClient = useQueryClient();
  const providersQuery = useQuery({
    queryKey: ["voice-agent-providers"],
    queryFn: () => api.voiceAgents.providers(),
  });

  const activeMutation = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      api.voiceAgents.setAgentActive(id, active),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["voice-agent-providers"] });
      toast.success("Agent availability updated");
    },
    onError: (error) => toast.error(errorText(error, "Couldn't update agent")),
  });
  const syncMutation = useMutation({
    mutationFn: (id: string) => api.voiceAgents.syncProvider(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["voice-agent-providers"] });
      toast.success("Agent list refreshed");
    },
    onError: (error) => toast.error(errorText(error, "Couldn't refresh agents")),
  });
  const removeMutation = useMutation({
    mutationFn: (id: string) => api.voiceAgents.removeProvider(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["voice-agent-providers"] });
      toast.success("Provider removed");
    },
    onError: (error) => toast.error(errorText(error, "Couldn't remove provider")),
  });
  const visibleProviders = (providersQuery.data ?? []).filter(
    (provider) => providerFilter === "all" || provider.provider === providerFilter,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Agents"
        description="Connect voice-agent platforms and choose which agents are available in your CRM."
        actions={
          <Guarded perm="ai.configure">
            <Button onClick={() => setDialogOpen(true)}>
              <Plus className="mr-2 size-4" />
              Add Provider
            </Button>
          </Guarded>
        }
      />

      {providersQuery.isPending ? (
        <ListSkeleton rows={3} />
      ) : providersQuery.isError ? (
        <ErrorState onRetry={() => void providersQuery.refetch()} />
      ) : providersQuery.data.length === 0 ? (
        <Card>
          <EmptyState
            icon={Bot}
            title="No providers connected"
            description="Connect Sarvam or ElevenLabs to see their voice agents here."
            action={
              <Guarded perm="ai.configure">
                <Button onClick={() => setDialogOpen(true)}>
                  <Plus className="mr-2 size-4" />
                  Add Provider
                </Button>
              </Guarded>
            }
          />
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">Providers</h2>
              <p className="text-sm text-muted-foreground">
                Browse voice agents by the platform they belong to.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="agent-provider-filter" className="whitespace-nowrap">
                Provider
              </Label>
              <Select
                value={providerFilter}
                onValueChange={(value) => setProviderFilter(value as AgentProvider | "all")}
              >
                <SelectTrigger id="agent-provider-filter" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="elevenlabs">ElevenLabs</SelectItem>
                  <SelectItem value="sarvam">Sarvam</SelectItem>
                  <SelectItem value="all">All providers</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {visibleProviders.length === 0 ? (
            <Card>
              <EmptyState
                icon={Bot}
                title={
                  providerFilter === "all"
                    ? "No agents found"
                    : `No ${providerLabels[providerFilter]} agents`
                }
                description="Connect this provider or switch the provider filter to view the agents you have already added."
                action={
                  <Guarded perm="ai.configure">
                    <Button onClick={() => setDialogOpen(true)}>
                      <Plus className="mr-2 size-4" />
                      Add Provider
                    </Button>
                  </Guarded>
                }
              />
            </Card>
          ) : (
            visibleProviders.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                syncing={syncMutation.isPending && syncMutation.variables === provider.id}
                removing={removeMutation.isPending && removeMutation.variables === provider.id}
                onSync={() => syncMutation.mutate(provider.id)}
                onRemoveProvider={() => removeMutation.mutate(provider.id)}
                onAgentActiveChange={(agent, active) =>
                  activeMutation.mutate({ id: agent.id, active })
                }
                {...(activeMutation.isPending
                  ? { updatingAgentId: activeMutation.variables.id }
                  : {})}
              />
            ))
          )}
        </div>
      )}

      <AddProviderDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onAdded={() => void queryClient.invalidateQueries({ queryKey: ["voice-agent-providers"] })}
      />
    </div>
  );
}

function ProviderCard({
  provider,
  syncing,
  removing,
  onSync,
  onRemoveProvider,
  onAgentActiveChange,
  updatingAgentId,
}: {
  provider: AgentProviderConnection;
  syncing: boolean;
  removing: boolean;
  onSync: () => void;
  onRemoveProvider: () => void;
  onAgentActiveChange: (agent: ProviderAgent, active: boolean) => void;
  updatingAgentId?: string;
}) {
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
            <Phone className="size-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold">{provider.name}</h2>
              <Badge variant="secondary">{providerLabels[provider.provider]}</Badge>
              {provider.managedByServer && <Badge variant="outline">Server config</Badge>}
            </div>
            <p className="text-sm text-muted-foreground">
              API key: <span className="font-mono">{provider.maskedApiKey}</span>
            </p>
          </div>
        </div>
        <Guarded perm="ai.configure">
          <div className="flex items-center gap-1">
            {provider.provider === "elevenlabs" && (
              <Button variant="outline" size="sm" onClick={onSync} loading={syncing}>
                <RefreshCw className="mr-2 size-4" />
                Sync agents
              </Button>
            )}
            {!provider.managedByServer && (
              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:text-destructive"
                aria-label={`Remove ${provider.name}`}
                onClick={onRemoveProvider}
                loading={removing}
              >
                <Trash2 className="size-4" />
              </Button>
            )}
          </div>
        </Guarded>
      </div>

      {provider.syncWarning && (
        <p className="border-b bg-warning-soft px-4 py-2 text-sm text-warning">
          {provider.syncWarning}
        </p>
      )}
      {provider.agents.length === 0 ? (
        <p className="p-5 text-sm text-muted-foreground">
          No agents found for this provider. Check the account and sync again.
        </p>
      ) : (
        <ul className="divide-y">
          {provider.agents.map((agent) => (
            <li
              key={agent.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{agent.name}</span>
                  <Badge variant="outline">{agent.modality}</Badge>
                  {agent.providerVersion && (
                    <span className="text-xs text-muted-foreground">
                      Version {agent.providerVersion}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                  {agent.providerAgentId}
                </p>
                {agent.tags && agent.tags.length > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">{agent.tags.join(" · ")}</p>
                )}
              </div>
              <Guarded perm="ai.configure">
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span>{agent.active ? "Available in CRM" : "Not selected"}</span>
                  <Switch
                    checked={agent.active}
                    disabled={updatingAgentId === agent.id}
                    onCheckedChange={(active) => onAgentActiveChange(agent, active)}
                    aria-label={`Make ${agent.name} available in CRM`}
                  />
                </label>
              </Guarded>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function AddProviderDialog({
  open,
  onOpenChange,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => void;
}) {
  const [provider, setProvider] = useState<AgentProvider>("elevenlabs");
  const [name, setName] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [agentId, setAgentId] = useState("");
  const [agentName, setAgentName] = useState("");
  const [agentVersion, setAgentVersion] = useState("1");

  const add = useMutation({
    mutationFn: (input: AddAgentProviderInput) => api.voiceAgents.addProvider(input),
    onSuccess: (connection) => {
      onAdded();
      onOpenChange(false);
      setName("");
      setApiKey("");
      setAgentId("");
      setAgentName("");
      setAgentVersion("1");
      toast.success(
        `${providerLabels[connection.provider]} connected — ${connection.agents.length} agent${connection.agents.length === 1 ? "" : "s"} found`,
      );
    },
    onError: (error) => toast.error(errorText(error, "Couldn't connect provider")),
  });

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const base = { name: name.trim(), apiKey: apiKey.trim() };
    if (provider === "elevenlabs") {
      add.mutate({ provider, ...base });
    } else {
      add.mutate({
        provider,
        ...base,
        agentId: agentId.trim(),
        agentName: agentName.trim(),
        agentVersion: Number(agentVersion),
      });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!add.isPending) onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add Provider</DialogTitle>
          <DialogDescription>
            Connect a provider once. Its agents will be listed below for you to select.
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={submit}>
          <div className="space-y-1.5">
            <Label>Platform</Label>
            <Select value={provider} onValueChange={(value) => setProvider(value as AgentProvider)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="elevenlabs">ElevenLabs</SelectItem>
                <SelectItem value="sarvam">Sarvam</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-provider-name">Provider name</Label>
            <Input
              id="agent-provider-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={`e.g. ${providerLabels[provider]} workspace`}
              maxLength={100}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-provider-key">API key</Label>
            <Input
              id="agent-provider-key"
              type="password"
              autoComplete="new-password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder="Paste provider API key"
              minLength={10}
              maxLength={500}
              required
            />
            <p className="text-xs text-muted-foreground">
              The key is encrypted on the server and never shown again.
            </p>
          </div>

          {provider === "elevenlabs" ? (
            <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
              We’ll fetch the agents available to this ElevenLabs API key. They’ll start unselected;
              enable only the agents you want to use in the CRM.
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="sarvam-agent-id">Sarvam agent ID</Label>
                <Input
                  id="sarvam-agent-id"
                  value={agentId}
                  onChange={(event) => setAgentId(event.target.value)}
                  placeholder="Agent app ID"
                  maxLength={200}
                  required
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="sarvam-agent-name">Agent name</Label>
                  <Input
                    id="sarvam-agent-name"
                    value={agentName}
                    onChange={(event) => setAgentName(event.target.value)}
                    placeholder="Admissions follow-up"
                    maxLength={200}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sarvam-agent-version">Agent version</Label>
                  <Input
                    id="sarvam-agent-version"
                    type="number"
                    min={1}
                    step={1}
                    value={agentVersion}
                    onChange={(event) => setAgentVersion(event.target.value)}
                    required
                  />
                </div>
              </div>
              <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
                This Sarvam integration doesn’t currently fetch an agent catalog, so register the
                agent ID and version here. The entry will appear under this provider.
              </p>
            </>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={add.isPending}
            >
              Cancel
            </Button>
            <Button type="submit" loading={add.isPending} disabled={!name.trim() || !apiKey.trim()}>
              Connect and list agents
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
