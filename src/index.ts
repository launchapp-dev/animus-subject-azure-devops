import { definePlugin, PluginKind, type Subject, type SubjectBackend, type SubjectCreateRequest, type SubjectListParams, type SubjectPatch, type SubjectStatus } from "@launchapp-dev/animus-plugin-sdk";

const NAME = "animus-subject-azure-devops";
const VERSION = "0.1.0";
const SUBJECT_KIND = "azure_devops.work_item";

interface Config {
  baseUrl: string;
  organization: string;
  project: string;
  token: string;
  apiVersion: string;
  workItemType: string;
  areaPath?: string;
  iterationPath?: string;
  statusMap: Record<SubjectStatus, string>;
}

interface JsonPatchOperation {
  op: "add" | "remove" | "replace";
  path: string;
  value?: unknown;
}

interface AzureLink {
  href?: string;
}

interface AzureIdentity {
  displayName?: string;
  uniqueName?: string;
  id?: string;
}

interface AzureWorkItem {
  id?: number;
  rev?: number;
  fields?: Record<string, unknown>;
  relations?: unknown[];
  url?: string;
  _links?: {
    html?: AzureLink;
    self?: AzureLink;
  };
}

interface WiqlResult {
  workItems?: Array<{ id?: number; url?: string }>;
}

interface BatchResult {
  value?: AzureWorkItem[];
}

const WORK_ITEM_FIELDS = [
  "System.Id",
  "System.Title",
  "System.Description",
  "System.State",
  "System.CreatedDate",
  "System.ChangedDate",
  "System.AssignedTo",
  "System.Tags",
  "System.WorkItemType",
  "System.TeamProject",
  "System.AreaPath",
  "System.IterationPath",
  "System.Reason",
  "Microsoft.VSTS.Common.Priority",
];

function optionalEnv(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === "" ? undefined : raw;
}

function readConfig(): Config {
  const organization = optionalEnv("AZURE_DEVOPS_ORG") ?? optionalEnv("AZURE_DEVOPS_ORGANIZATION");
  const project = optionalEnv("AZURE_DEVOPS_PROJECT");
  const token = optionalEnv("AZURE_DEVOPS_PAT") ?? optionalEnv("AZURE_DEVOPS_TOKEN");
  if (!organization) throw new Error("AZURE_DEVOPS_ORG is required");
  if (!project) throw new Error("AZURE_DEVOPS_PROJECT is required");
  if (!token) throw new Error("AZURE_DEVOPS_PAT is required");
  return {
    baseUrl: (optionalEnv("AZURE_DEVOPS_BASE_URL") ?? "https://dev.azure.com").replace(/\/+$/, ""),
    organization,
    project,
    token,
    apiVersion: optionalEnv("AZURE_DEVOPS_API_VERSION") ?? "7.1",
    workItemType: optionalEnv("AZURE_DEVOPS_WORK_ITEM_TYPE") ?? "Task",
    areaPath: optionalEnv("AZURE_DEVOPS_AREA_PATH"),
    iterationPath: optionalEnv("AZURE_DEVOPS_ITERATION_PATH"),
    statusMap: {
      ready: optionalEnv("AZURE_DEVOPS_READY_STATE") ?? "New",
      "in-progress": optionalEnv("AZURE_DEVOPS_IN_PROGRESS_STATE") ?? "Active",
      blocked: optionalEnv("AZURE_DEVOPS_BLOCKED_STATE") ?? "Blocked",
      done: optionalEnv("AZURE_DEVOPS_DONE_STATE") ?? "Closed",
      cancelled: optionalEnv("AZURE_DEVOPS_CANCELLED_STATE") ?? "Removed",
    },
  };
}

function workItemId(id: string | number): string {
  return `${SUBJECT_KIND}:${id}`;
}

function parseWorkItemId(id: string): string {
  const raw = id.startsWith(`${SUBJECT_KIND}:`) ? id.slice(`${SUBJECT_KIND}:`.length) : id;
  if (/^\d+$/.test(raw)) return raw;
  throw new Error(`expected id '${SUBJECT_KIND}:<work-item-id>', got '${id}'`);
}

function field(item: AzureWorkItem, name: string): unknown {
  return item.fields?.[name];
}

function stringField(item: AzureWorkItem, name: string): string | undefined {
  const value = field(item, name);
  if (value === undefined || value === null) return undefined;
  return String(value);
}

function toIso(value: unknown): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const millis = typeof value === "number" ? value : Date.parse(String(value));
  return Number.isFinite(millis) ? new Date(millis).toISOString() : undefined;
}

function identityName(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return undefined;
  const identity = value as AzureIdentity;
  return identity.displayName ?? identity.uniqueName ?? identity.id;
}

function labelsFromTags(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const seen = new Set<string>();
  for (const tag of value.split(";")) {
    const label = tag.trim();
    if (label) seen.add(label);
  }
  return [...seen];
}

function tagsFromLabels(labels: Iterable<string>): string {
  return [...new Set([...labels].map((label) => label.trim()).filter(Boolean))].join("; ");
}

function statusFromNative(value: string | undefined): SubjectStatus {
  const normalized = (value ?? "").trim().toLowerCase();
  if (!normalized) return "ready";
  if (normalized.includes("remove") || normalized.includes("cancel") || normalized.includes("abandon")) return "cancelled";
  if (normalized.includes("closed") || normalized.includes("done") || normalized.includes("resolved") || normalized.includes("completed")) return "done";
  if (normalized.includes("block") || normalized.includes("imped")) return "blocked";
  if (normalized.includes("active") || normalized.includes("progress") || normalized.includes("committed") || normalized.includes("review")) return "in-progress";
  return "ready";
}

function subjectFromWorkItem(item: AzureWorkItem): Subject {
  const id = item.id ?? Number(stringField(item, "System.Id"));
  const created = toIso(field(item, "System.CreatedDate")) ?? toIso(field(item, "System.ChangedDate")) ?? new Date().toISOString();
  const updated = toIso(field(item, "System.ChangedDate")) ?? created;
  const native = stringField(item, "System.State");
  const priority = Number(field(item, "Microsoft.VSTS.Common.Priority"));
  return {
    id: workItemId(id),
    kind: SUBJECT_KIND,
    title: stringField(item, "System.Title") ?? String(id),
    description: stringField(item, "System.Description"),
    status: statusFromNative(native),
    created_at: created,
    updated_at: updated,
    labels: labelsFromTags(field(item, "System.Tags")),
    assignee: identityName(field(item, "System.AssignedTo")),
    url: item._links?.html?.href ?? item.url,
    native_status: native,
    priority: Number.isFinite(priority) ? priority : undefined,
    custom: {
      azure_id: id,
      rev: item.rev,
      work_item_type: stringField(item, "System.WorkItemType"),
      team_project: stringField(item, "System.TeamProject"),
      area_path: stringField(item, "System.AreaPath"),
      iteration_path: stringField(item, "System.IterationPath"),
      reason: stringField(item, "System.Reason"),
      fields: item.fields,
      relations: item.relations,
    },
  };
}

function matchesFilters(item: AzureWorkItem, params: SubjectListParams): boolean {
  const subject = subjectFromWorkItem(item);
  if (params.status && params.status.length > 0 && !params.status.includes(subject.status)) return false;
  if (params.assignee && params.assignee.length > 0 && (!subject.assignee || !params.assignee.includes(subject.assignee))) return false;
  const labels = new Set(subject.labels ?? []);
  if (params.labels_all && !params.labels_all.every((label) => labels.has(label))) return false;
  if (params.labels_any && params.labels_any.length > 0 && !params.labels_any.some((label) => labels.has(label))) return false;
  if (params.updated_since && new Date(subject.updated_at) < new Date(params.updated_since)) return false;
  return true;
}

function nativeStatusFor(config: Config, status: SubjectStatus | undefined): string | undefined {
  return status ? config.statusMap[status] : undefined;
}

function addFieldPatch(ops: JsonPatchOperation[], path: string, value: unknown, op: "add" | "replace" = "add"): void {
  if (value !== undefined) ops.push({ op, path: `/fields/${path}`, value });
}

function createPatch(config: Config, params: SubjectCreateRequest): JsonPatchOperation[] {
  const ops: JsonPatchOperation[] = [];
  addFieldPatch(ops, "System.Title", params.title);
  addFieldPatch(ops, "System.Description", params.description);
  addFieldPatch(ops, "System.State", nativeStatusFor(config, params.status));
  addFieldPatch(ops, "System.AssignedTo", params.assignee);
  if (params.labels && params.labels.length > 0) addFieldPatch(ops, "System.Tags", tagsFromLabels(params.labels));
  addFieldPatch(ops, "Microsoft.VSTS.Common.Priority", params.priority);
  addFieldPatch(ops, "System.AreaPath", typeof params.custom?.area_path === "string" ? params.custom.area_path : config.areaPath);
  addFieldPatch(ops, "System.IterationPath", typeof params.custom?.iteration_path === "string" ? params.custom.iteration_path : config.iterationPath);
  if (params.custom?.fields && typeof params.custom.fields === "object" && !Array.isArray(params.custom.fields)) {
    for (const [name, value] of Object.entries(params.custom.fields)) addFieldPatch(ops, name, value);
  }
  return ops;
}

function updatePatch(config: Config, patch: SubjectPatch, current?: AzureWorkItem): JsonPatchOperation[] {
  const ops: JsonPatchOperation[] = [];
  addFieldPatch(ops, "System.State", nativeStatusFor(config, patch.status), "replace");
  if (patch.assignee !== undefined) addFieldPatch(ops, "System.AssignedTo", patch.assignee ?? "", "replace");
  if (patch.labels_add || patch.labels_remove) {
    const labels = new Set(labelsFromTags(field(current ?? {}, "System.Tags")));
    for (const label of patch.labels_add ?? []) labels.add(label);
    for (const label of patch.labels_remove ?? []) labels.delete(label);
    addFieldPatch(ops, "System.Tags", tagsFromLabels(labels), "replace");
  }
  if (patch.comment) addFieldPatch(ops, "System.History", patch.comment);
  if (patch.custom && typeof patch.custom.title === "string") addFieldPatch(ops, "System.Title", patch.custom.title, "replace");
  if (patch.custom && typeof patch.custom.description === "string") addFieldPatch(ops, "System.Description", patch.custom.description, "replace");
  if (patch.custom && typeof patch.custom.priority === "number") addFieldPatch(ops, "Microsoft.VSTS.Common.Priority", patch.custom.priority, "replace");
  if (patch.custom && typeof patch.custom.area_path === "string") addFieldPatch(ops, "System.AreaPath", patch.custom.area_path, "replace");
  if (patch.custom && typeof patch.custom.iteration_path === "string") addFieldPatch(ops, "System.IterationPath", patch.custom.iteration_path, "replace");
  if (patch.custom?.fields && typeof patch.custom.fields === "object" && !Array.isArray(patch.custom.fields)) {
    for (const [name, value] of Object.entries(patch.custom.fields)) addFieldPatch(ops, name, value, "replace");
  }
  return ops;
}

function wiqlQuery(params: SubjectListParams): string {
  const clauses = ["[System.TeamProject] = @project"];
  if (params.updated_since) clauses.push(`[System.ChangedDate] >= '${new Date(params.updated_since).toISOString()}'`);
  return `SELECT [System.Id] FROM WorkItems WHERE ${clauses.join(" AND ")} ORDER BY [System.ChangedDate] DESC`;
}

class AzureDevOpsClient {
  constructor(private readonly config: Config) {}

  private url(path: string, extra: Record<string, string | undefined> = {}): string {
    const query = new URLSearchParams({ "api-version": this.config.apiVersion });
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) query.set(key, value);
    }
    return `${this.config.baseUrl}/${encodeURIComponent(this.config.organization)}/${encodeURIComponent(this.config.project)}/_apis/wit${path}?${query}`;
  }

  async request<T>(path: string, init: RequestInit = {}, extra: Record<string, string | undefined> = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Basic ${Buffer.from(`:${this.config.token}`).toString("base64")}`);
    headers.set("Accept", "application/json");
    if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await fetch(this.url(path, extra), { ...init, headers });
    const text = await response.text();
    if (!response.ok) throw new Error(`Azure DevOps API ${response.status} ${response.statusText}: ${text.slice(0, 500)}`);
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  async list(params: SubjectListParams): Promise<AzureWorkItem[]> {
    const limit = Math.max(1, Math.min(params.limit ?? 100, 200));
    const result = await this.request<WiqlResult>("/wiql", {
      method: "POST",
      body: JSON.stringify({ query: wiqlQuery(params) }),
    }, { "$top": String(limit) });
    const ids = (result.workItems ?? []).map((item) => item.id).filter((id): id is number => typeof id === "number");
    if (ids.length === 0) return [];
    const batch = await this.request<BatchResult>("/workitemsbatch", {
      method: "POST",
      body: JSON.stringify({ ids, fields: WORK_ITEM_FIELDS, $expand: "Relations" }),
    });
    return batch.value ?? [];
  }

  async get(id: string): Promise<AzureWorkItem> {
    return this.request<AzureWorkItem>(`/workitems/${encodeURIComponent(id)}`, {}, { "$expand": "Relations" });
  }

  async create(params: SubjectCreateRequest): Promise<AzureWorkItem> {
    return this.request<AzureWorkItem>(`/workitems/$${encodeURIComponent(this.config.workItemType)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json-patch+json" },
      body: JSON.stringify(createPatch(this.config, params)),
    }, { "$expand": "Relations" });
  }

  async update(id: string, patch: SubjectPatch): Promise<AzureWorkItem> {
    const needsCurrent = (patch.labels_add?.length ?? 0) > 0 || (patch.labels_remove?.length ?? 0) > 0;
    const current = needsCurrent ? await this.get(id) : undefined;
    const ops = updatePatch(this.config, patch, current);
    if (ops.length > 0) {
      await this.request<AzureWorkItem>(`/workitems/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json-patch+json" },
        body: JSON.stringify(ops),
      }, { "$expand": "Relations" });
    }
    return this.get(id);
  }
}

function buildBackend(): SubjectBackend {
  let cached: { client: AzureDevOpsClient } | null = null;
  const runtime = (): { client: AzureDevOpsClient } => {
    cached ??= { client: new AzureDevOpsClient(readConfig()) };
    return cached;
  };
  return {
    async list(params) {
      const { client } = runtime();
      return {
        subjects: (await client.list(params)).filter((item) => matchesFilters(item, params)).map(subjectFromWorkItem),
        next_cursor: null,
        fetched_at: new Date().toISOString(),
      };
    },
    async get(params) {
      const { client } = runtime();
      return subjectFromWorkItem(await client.get(parseWorkItemId(params.id)));
    },
    async create(params) {
      const { client } = runtime();
      return subjectFromWorkItem(await client.create(params));
    },
    async update(params) {
      const { client } = runtime();
      return subjectFromWorkItem(await client.update(parseWorkItemId(params.id), params.patch));
    },
    async status(params) {
      const { client } = runtime();
      return subjectFromWorkItem(await client.update(parseWorkItemId(params.id), { status: params.status }));
    },
    schema() {
      return {
        kinds: [SUBJECT_KIND],
        status_values: ["ready", "in-progress", "blocked", "done", "cancelled"],
        supports_watch: false,
        supports_create: true,
        supports_pagination: false,
        native_status_values: ["New", "Active", "Blocked", "Closed", "Removed"],
        status_dispatch_hints: [
          { native_status: "New", status: "ready" },
          { native_status: "Active", status: "in-progress" },
          { native_status: "Closed", status: "done" },
        ],
        custom_fields: ["azure_id", "rev", "work_item_type", "team_project", "area_path", "iteration_path", "reason", "fields", "relations"],
      };
    },
    async health() {
      try {
        const { client } = runtime();
        await client.request("/wiql", { method: "POST", body: JSON.stringify({ query: "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project" }) }, { "$top": "1" });
        return { status: "healthy", uptime_ms: null, memory_usage_bytes: null, last_error: null };
      } catch (err) {
        return { status: "unhealthy", uptime_ms: null, memory_usage_bytes: null, last_error: String(err) };
      }
    },
  };
}

export { AzureDevOpsClient, createPatch, labelsFromTags, matchesFilters, nativeStatusFor, parseWorkItemId, statusFromNative, subjectFromWorkItem, tagsFromLabels, toIso, updatePatch, wiqlQuery };

const plugin = definePlugin({
  kind: PluginKind.SubjectBackend,
  name: NAME,
  version: VERSION,
  description: "Azure DevOps work items subject backend plugin for Animus",
  subject_kinds: [SUBJECT_KIND],
  env_required: [
    { name: "AZURE_DEVOPS_ORG", description: "Azure DevOps organization. AZURE_DEVOPS_ORGANIZATION is accepted as an alias.", required: true },
    { name: "AZURE_DEVOPS_PROJECT", description: "Azure DevOps project name or id.", required: true },
    { name: "AZURE_DEVOPS_PAT", description: "Azure DevOps personal access token. AZURE_DEVOPS_TOKEN is accepted as an alias.", required: true, sensitive: true },
    { name: "AZURE_DEVOPS_BASE_URL", description: "Azure DevOps base URL. Defaults to https://dev.azure.com.", required: false },
    { name: "AZURE_DEVOPS_API_VERSION", description: "Azure DevOps REST API version. Defaults to 7.1.", required: false },
    { name: "AZURE_DEVOPS_WORK_ITEM_TYPE", description: "Work item type for create calls. Defaults to Task.", required: false },
    { name: "AZURE_DEVOPS_AREA_PATH", description: "Default area path for create calls.", required: false },
    { name: "AZURE_DEVOPS_ITERATION_PATH", description: "Default iteration path for create calls.", required: false },
    { name: "AZURE_DEVOPS_READY_STATE", description: "Native state for Animus ready.", required: false },
    { name: "AZURE_DEVOPS_IN_PROGRESS_STATE", description: "Native state for Animus in-progress.", required: false },
    { name: "AZURE_DEVOPS_BLOCKED_STATE", description: "Native state for Animus blocked.", required: false },
    { name: "AZURE_DEVOPS_DONE_STATE", description: "Native state for Animus done.", required: false },
    { name: "AZURE_DEVOPS_CANCELLED_STATE", description: "Native state for Animus cancelled.", required: false },
  ],
  impl: buildBackend(),
});

function isDirectRun(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("index.cjs") || entry.endsWith("index.js") || entry.endsWith(NAME);
}

if (isDirectRun()) {
  plugin.run().catch((err) => {
    process.stderr.write(`[${NAME}] fatal: ${String(err)}\n`);
    process.exit(1);
  });
}
