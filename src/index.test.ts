import { describe, expect, it } from "vitest";
import { createPatch, labelsFromTags, matchesFilters, nativeStatusFor, parseWorkItemId, statusFromNative, subjectFromWorkItem, tagsFromLabels, toIso, updatePatch, wiqlQuery } from "./index.js";

const config = {
  baseUrl: "https://dev.azure.com",
  organization: "acme",
  project: "Launch",
  token: "pat",
  apiVersion: "7.1",
  workItemType: "Task",
  areaPath: "Launch\\Platform",
  iterationPath: "Launch\\Sprint 1",
  statusMap: {
    ready: "New",
    "in-progress": "Active",
    blocked: "Blocked",
    done: "Closed",
    cancelled: "Removed",
  },
};

const item = {
  id: 42,
  rev: 7,
  fields: {
    "System.Id": 42,
    "System.Title": "Ship Azure bridge",
    "System.Description": "Wire work items into Animus.",
    "System.State": "Active",
    "System.CreatedDate": "2026-01-01T00:00:00Z",
    "System.ChangedDate": "2026-01-02T00:00:00Z",
    "System.AssignedTo": { displayName: "Sam", uniqueName: "sam@example.com" },
    "System.Tags": "launch; azure; launch",
    "System.WorkItemType": "Task",
    "System.TeamProject": "Launch",
    "System.AreaPath": "Launch\\Platform",
    "System.IterationPath": "Launch\\Sprint 1",
    "Microsoft.VSTS.Common.Priority": 2,
  },
  _links: { html: { href: "https://dev.azure.com/acme/Launch/_workitems/edit/42" } },
};

describe("Azure DevOps subject mapping", () => {
  it("parses canonical ids and raw ids", () => {
    expect(parseWorkItemId("azure_devops.work_item:42")).toBe("42");
    expect(parseWorkItemId("42")).toBe("42");
    expect(() => parseWorkItemId("azure_devops.work_item:x")).toThrow(/expected id/);
  });

  it("maps states and tags", () => {
    expect(statusFromNative("Active")).toBe("in-progress");
    expect(statusFromNative("Blocked")).toBe("blocked");
    expect(statusFromNative("Closed")).toBe("done");
    expect(statusFromNative("Removed")).toBe("cancelled");
    expect(nativeStatusFor(config, "done")).toBe("Closed");
    expect(labelsFromTags("a; b; a")).toEqual(["a", "b"]);
    expect(tagsFromLabels(["a", "b", "a"])).toBe("a; b");
  });

  it("builds create and update json patch documents", () => {
    expect(createPatch(config, { kind: "azure_devops.work_item", title: "New task", description: "Text", status: "done", labels: ["launch"], assignee: "sam@example.com", priority: 2 })).toEqual([
      { op: "add", path: "/fields/System.Title", value: "New task" },
      { op: "add", path: "/fields/System.Description", value: "Text" },
      { op: "add", path: "/fields/System.State", value: "Closed" },
      { op: "add", path: "/fields/System.AssignedTo", value: "sam@example.com" },
      { op: "add", path: "/fields/System.Tags", value: "launch" },
      { op: "add", path: "/fields/Microsoft.VSTS.Common.Priority", value: 2 },
      { op: "add", path: "/fields/System.AreaPath", value: "Launch\\Platform" },
      { op: "add", path: "/fields/System.IterationPath", value: "Launch\\Sprint 1" },
    ]);
    expect(updatePatch(config, { status: "blocked", labels_add: ["blocked"], labels_remove: ["azure"], comment: "Blocked by dependency", custom: { title: "Blocked task" } }, item)).toEqual([
      { op: "replace", path: "/fields/System.State", value: "Blocked" },
      { op: "replace", path: "/fields/System.Tags", value: "launch; blocked" },
      { op: "add", path: "/fields/System.History", value: "Blocked by dependency" },
      { op: "replace", path: "/fields/System.Title", value: "Blocked task" },
    ]);
  });

  it("builds WIQL and applies filters", () => {
    expect(wiqlQuery({ updated_since: "2026-01-01T00:00:00Z" })).toContain("[System.ChangedDate] >=");
    expect(toIso("2026-01-01T00:00:00Z")).toBe("2026-01-01T00:00:00.000Z");
    expect(matchesFilters(item, { labels_all: ["launch"], assignee: ["Sam"] })).toBe(true);
    expect(matchesFilters(item, { labels_all: ["support"] })).toBe(false);
    expect(matchesFilters(item, { updated_since: "2026-02-01T00:00:00.000Z" })).toBe(false);
  });

  it("emits required Animus subject fields", () => {
    expect(subjectFromWorkItem(item)).toMatchObject({
      id: "azure_devops.work_item:42",
      kind: "azure_devops.work_item",
      title: "Ship Azure bridge",
      assignee: "Sam",
      native_status: "Active",
      priority: 2,
    });
  });
});
