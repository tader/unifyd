import type { Priority, SourceConnection, SourcePlugin, TaskState, TodoTask } from "../types";
import { authHeaders } from "../storage/taskRepository";

type JiraAdfNode = {
  type?: string;
  text?: string;
  content?: JiraAdfNode[];
};

type JiraIssue = {
  id: string;
  key: string;
  self?: string;
  fields: {
    summary?: string;
    description?: string | JiraAdfNode | null;
    duedate?: string | null;
    labels?: string[];
    priority?: {
      name?: string;
    } | null;
    project?: {
      key?: string;
      name?: string;
    };
    status?: {
      name?: string;
    };
  };
};

function hasUsableCredentials(connection: SourceConnection) {
  const siteUrl = connection.settings.siteUrl?.trim();
  const email = connection.settings.email?.trim();
  const apiToken = connection.settings.apiToken?.trim();

  return Boolean(siteUrl && email && apiToken) && !apiToken?.includes("•");
}

function normalizeSiteUrl(siteUrl: string) {
  return siteUrl.replace(/\/+$/, "");
}

function jiraPriorityToApp(priority: string | undefined): Priority {
  const normalized = priority?.toLowerCase() ?? "";
  if (normalized.includes("highest") || normalized.includes("high") || normalized.includes("blocker")) return "High";
  if (normalized.includes("medium")) return "Medium";
  if (normalized.includes("low") || normalized.includes("lowest")) return "Low";
  return "None";
}

function jiraStatusToState(status: string | undefined, connection: SourceConnection): TaskState {
  const normalized = status?.trim().toLowerCase() ?? "";
  const todo = connection.settings.todoStateName?.trim().toLowerCase() || "to do";
  const inProgress = connection.settings.inProgressStateName?.trim().toLowerCase() || "in progress";
  const done = connection.settings.doneStateName?.trim().toLowerCase() || "done";

  if (normalized === done || normalized.includes("done") || normalized.includes("closed")) return "Done";
  if (normalized === inProgress || normalized.includes("progress")) return "In Progress";
  if (normalized === todo || normalized.includes("todo") || normalized.includes("to do")) return "Todo";
  return "Todo";
}

function adfToText(value: JiraIssue["fields"]["description"]): string {
  if (!value) return "";
  if (typeof value === "string") return value;

  const parts: string[] = [];
  const visit = (node: JiraAdfNode) => {
    if (node.text) parts.push(node.text);
    node.content?.forEach(visit);
  };
  visit(value);
  return parts.join(" ").trim();
}

async function fetchJiraIssues(connection: SourceConnection): Promise<JiraIssue[]> {
  const response = await fetch("/api/jira/sync", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify({
      connectionId: connection.id,
    }),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({ error: "" }));
    throw new Error(payload.error || `Jira sync failed (${response.status})`);
  }

  const payload = await response.json();
  return payload.issues ?? [];
}

async function updateJiraTask(connection: SourceConnection, task: TodoTask, action: "set-state" | "delete", state?: TaskState) {
  const response = await fetch("/api/jira/task-action", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify({
      connectionId: connection.id,
      issueKey: task.externalId,
      action,
      state,
    }),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({ error: "" }));
    throw new Error(payload.error || `Jira task update failed (${response.status})`);
  }
}

async function fetchAllJiraIssues(connection: SourceConnection): Promise<TodoTask[]> {
  if (!hasUsableCredentials(connection)) {
    return [];
  }

  const issues = await fetchJiraIssues(connection);
  const siteUrl = normalizeSiteUrl(connection.settings.siteUrl);

  return issues.map((issue) => ({
    id: `jira-${connection.id}-${issue.id}`,
    externalId: issue.key,
    sourceId: "jira",
    connectionId: connection.id,
    title: issue.fields.summary ?? issue.key,
    priority: jiraPriorityToApp(issue.fields.priority?.name),
    due: issue.fields.duedate ?? "No date",
    project: issue.fields.project?.name ?? issue.fields.project?.key ?? "Jira",
    labels: issue.fields.labels ?? [],
    notes: adfToText(issue.fields.description) || issue.fields.status?.name || "",
    url: `${siteUrl}/browse/${issue.key}`,
    state: jiraStatusToState(issue.fields.status?.name, connection),
    completed: jiraStatusToState(issue.fields.status?.name, connection) === "Done",
  }));
}

export const jiraPlugin: SourcePlugin = {
  id: "jira",
  name: "Jira",
  color: "#2563eb",
  supportsMultipleAccounts: true,
  sync: fetchAllJiraIssues,
  setTaskState: (connection, task, state) => updateJiraTask(connection, task, "set-state", state),
  deleteTask: (connection, task) => updateJiraTask(connection, task, "delete"),
};
