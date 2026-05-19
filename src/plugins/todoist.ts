import type { Priority, SourceConnection, SourcePlugin, TaskState, TodoTask } from "../types";
import { authHeaders } from "../storage/taskRepository";

type TodoistApiTask = {
  id: string;
  content: string;
  description?: string;
  project_id?: string;
  labels?: string[];
  priority?: number;
  due?: {
    date?: string;
    string?: string;
    datetime?: string;
  } | null;
  checked?: boolean;
  url?: string;
};

function hasUsableToken(token: string | undefined) {
  return Boolean(token?.trim()) && !token?.includes("•");
}

function mapPriority(priority: number | undefined): Priority {
  if (priority === 4) return "High";
  if (priority === 3) return "Medium";
  if (priority === 2) return "Low";
  return "None";
}

function formatDue(due: TodoistApiTask["due"]) {
  if (!due) return "No date";
  return due.string ?? due.datetime ?? due.date ?? "No date";
}

async function fetchTodoistTasks(connection: SourceConnection): Promise<TodoistApiTask[]> {
  const response = await fetch("/api/todoist/sync", {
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
    throw new Error(`Todoist sync failed (${response.status})`);
  }

  const payload = await response.json();
  return payload.tasks ?? [];
}

async function updateTodoistTask(connection: SourceConnection, task: TodoTask, action: "set-state" | "delete", state?: TaskState) {
  const response = await fetch("/api/todoist/task-action", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify({
      connectionId: connection.id,
      taskId: task.externalId,
      action,
      state,
    }),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({ error: "" }));
    throw new Error(payload.error || `Todoist task update failed (${response.status})`);
  }
}

async function fetchAllTodoistTasks(connection: SourceConnection): Promise<TodoTask[]> {
  const token = connection.settings.token;
  if (!hasUsableToken(token)) {
    return [];
  }

  const results = await fetchTodoistTasks(connection);

  return results.map((task) => ({
    id: `todoist-${connection.id}-${task.id}`,
    externalId: task.id,
    sourceId: "todoist",
    connectionId: connection.id,
    title: task.content,
    priority: mapPriority(task.priority),
    due: formatDue(task.due),
    project: task.project_id ? `Project ${task.project_id}` : "Inbox",
    labels: task.labels ?? [],
    notes: task.description ?? "",
    url: task.url ?? `https://todoist.com/showTask?id=${task.id}`,
    state: task.checked ? "Done" : "Todo",
    completed: task.checked,
  }));
}

export const todoistPlugin: SourcePlugin = {
  id: "todoist",
  name: "Todoist",
  color: "#e8493a",
  supportsMultipleAccounts: true,
  sync: fetchAllTodoistTasks,
  setTaskState: (connection, task, state) => updateTodoistTask(connection, task, "set-state", state),
  deleteTask: (connection, task) => updateTodoistTask(connection, task, "delete"),
};
