import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import {
  createSession,
  createUser,
  findUserBySession,
  readAppState,
  readSourceConnections,
  readUsers,
  safeUser,
  updateUser,
  verifyPassword,
  withPassword,
  writeAppState,
  writeSourceConnections,
} from "./src/server/sqliteStore";
import type { AppSnapshot, DiaryItem } from "./src/types";

function readJsonBody(request: import("node:http").IncomingMessage) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response: import("node:http").ServerResponse, status: number, payload: unknown) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(payload));
}

function requireString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeSiteUrl(siteUrl: string) {
  return siteUrl.replace(/\/+$/, "");
}

function allowedHostsFromEnv() {
  const value = process.env.VITE_ALLOWED_HOSTS?.trim();
  if (!value) return undefined;
  if (value === "*") return true;
  return value
    .split(",")
    .map((host) => host.trim())
    .filter(Boolean);
}

function corsFromEnv() {
  const value = process.env.VITE_CORS_ORIGIN?.trim();
  if (!value) return undefined;
  if (value === "*") return true;
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function syncTimeoutMs() {
  const value = Number(process.env.SYNC_TIMEOUT_MS ?? 30000);
  return Number.isFinite(value) && value > 0 ? value : 30000;
}

function syncDebugEnabled() {
  return process.env.SYNC_DEBUG === "1" || process.env.SYNC_DEBUG === "true";
}

function logSync(message: string, details?: Record<string, unknown>) {
  if (!syncDebugEnabled()) return;
  console.log(`[sync] ${message}`, details ? JSON.stringify(details) : "");
}

function errorDetails(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: String(error) };
  const cause = error.cause as Record<string, unknown> | undefined;
  return {
    name: error.name,
    message: error.message,
    causeName: cause?.name,
    causeMessage: cause?.message,
    code: cause?.code,
    errno: cause?.errno,
    syscall: cause?.syscall,
    hostname: cause?.hostname,
    address: cause?.address,
    port: cause?.port,
  };
}

function syncError(error: unknown, label: string) {
  if (error instanceof Error && error.name === "TimeoutError") {
    return `${label} timed out after ${syncTimeoutMs()}ms`;
  }
  const details = errorDetails(error);
  const cause = [details.code, details.causeMessage].filter(Boolean).join(": ");
  const message = error instanceof Error ? error.message : label;
  return cause ? `${message} (${cause})` : message;
}

async function getConnection(connectionId: unknown, userId: string) {
  const connections = await readSourceConnections(userId);
  return connections.find((connection) => connection.id === connectionId);
}

async function getAuthenticatedUser(request: import("node:http").IncomingMessage) {
  const authorization = requireString(request.headers.authorization);
  const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : "";
  if (!token) return undefined;

  return findUserBySession(token);
}

function apiProxyPlugin() {
  return {
    name: "unifytasks-api-proxy",
    configureServer(server) {
      server.middlewares.use("/api/health", async (_request, response) => {
        sendJson(response, 200, { ok: true, app: "Unifyd" });
      });

      server.middlewares.use("/api/debug/network", async (request, response) => {
        if (request.method !== "GET") {
          sendJson(response, 405, { error: "Method not allowed" });
          return;
        }

        try {
          const user = await getAuthenticatedUser(request);
          if (!user) {
            sendJson(response, 401, { error: "Invalid session" });
            return;
          }

          const targets = ["https://api.todoist.com", "https://api.atlassian.com"];
          const results = await Promise.all(
            targets.map(async (url) => {
              const startedAt = Date.now();
              try {
                const result = await fetch(url, {
                  method: "HEAD",
                  signal: AbortSignal.timeout(syncTimeoutMs()),
                });
                return { url, ok: true, status: result.status, ms: Date.now() - startedAt };
              } catch (error) {
                return { url, ok: false, ms: Date.now() - startedAt, error: syncError(error, "Network check failed"), details: errorDetails(error) };
              }
            }),
          );
          sendJson(response, 200, { results });
        } catch (error) {
          sendJson(response, 500, { error: syncError(error, "Network debug failed"), details: errorDetails(error) });
        }
      });

      server.middlewares.use("/api/users", async (request, response) => {
        try {
          if (request.method === "GET") {
            const users = await readUsers();
            sendJson(response, 200, { hasUsers: users.length > 0 });
            return;
          }

          if (request.method === "POST") {
            const body = await readJsonBody(request);
            const name = requireString(body.name) || "User";
            const password = requireString(body.password);
            if (!password) {
              sendJson(response, 400, { error: "Missing password" });
              return;
            }
            const user = await createUser(name, password);
            const token = await createSession(user.id);
            sendJson(response, 200, { user: safeUser(user), token });
            return;
          }

          sendJson(response, 405, { error: "Method not allowed" });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "User request failed" });
        }
      });

      server.middlewares.use("/api/login", async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { error: "Method not allowed" });
          return;
        }

        try {
          const body = await readJsonBody(request);
          const identifier = requireString(body.identifier ?? body.userId).toLowerCase();
          const password = requireString(body.password);
          if (!identifier || !password) {
            sendJson(response, 400, { error: "Missing credentials" });
            return;
          }

          const users = await readUsers();
          const index = users.findIndex((user) =>
            [user.username, user.email, user.name, user.id].some((value) => value?.toLowerCase() === identifier),
          );
          if (index === -1) {
            sendJson(response, 401, { error: "Invalid credentials" });
            return;
          }

          let user = users[index];
          if (!user.passwordHash) {
            user = withPassword(user, password);
            await updateUser(user);
          } else if (!verifyPassword(password, user)) {
            sendJson(response, 401, { error: "Invalid credentials" });
            return;
          }

          const token = await createSession(user.id);
          sendJson(response, 200, { user: safeUser(user), token });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "Login failed" });
        }
      });

      server.middlewares.use("/api/session", async (request, response) => {
        if (request.method !== "GET") {
          sendJson(response, 405, { error: "Method not allowed" });
          return;
        }

        try {
          const user = await getAuthenticatedUser(request);
          if (!user) {
            sendJson(response, 401, { error: "Invalid session" });
            return;
          }
          sendJson(response, 200, { user: safeUser(user) });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "Session load failed" });
        }
      });

      server.middlewares.use("/api/account", async (request, response) => {
        if (request.method !== "PUT") {
          sendJson(response, 405, { error: "Method not allowed" });
          return;
        }

        try {
          const user = await getAuthenticatedUser(request);
          if (!user) {
            sendJson(response, 401, { error: "Invalid session" });
            return;
          }

          const body = await readJsonBody(request);
          const name = requireString(body.name) || user.name;
          const username = requireString(body.username) || undefined;
          const email = requireString(body.email) || undefined;
          const newPassword = requireString(body.newPassword);
          const currentPassword = requireString(body.currentPassword);
          let updatedUser = { ...user, name, username, email };

          if (newPassword) {
            if (!currentPassword || !verifyPassword(currentPassword, user)) {
              sendJson(response, 401, { error: "Current password required" });
              return;
            }
            updatedUser = withPassword(updatedUser, newPassword);
          }

          await updateUser(updatedUser);
          sendJson(response, 200, { user: safeUser(updatedUser) });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "Account update failed" });
        }
      });

      server.middlewares.use("/api/backup", async (request, response) => {
        try {
          const user = await getAuthenticatedUser(request);
          if (!user) {
            sendJson(response, 401, { error: "Invalid session" });
            return;
          }

          if (request.method === "GET") {
            sendJson(response, 200, {
              version: 1,
              exportedAt: new Date().toISOString(),
              user: safeUser(user),
              appState: await readAppState(user.id),
            });
            return;
          }

          if (request.method === "PUT") {
            const body = await readJsonBody(request);
            const state = (body.appState ?? body.state) as AppSnapshot | undefined;
            if (!state) {
              sendJson(response, 400, { error: "Missing backup state" });
              return;
            }
            await writeAppState(user.id, state);
            sendJson(response, 200, { ok: true, appState: await readAppState(user.id) });
            return;
          }

          sendJson(response, 405, { error: "Method not allowed" });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "Backup request failed" });
        }
      });

      server.middlewares.use("/api/app-state", async (request, response) => {
        try {
          if (request.method === "GET") {
            const user = await getAuthenticatedUser(request);
            if (!user) {
              sendJson(response, 401, { error: "Invalid session" });
              return;
            }
            sendJson(response, 200, await readAppState(user.id));
            return;
          }

          if (request.method === "PUT") {
            const body = await readJsonBody(request);
            const user = await getAuthenticatedUser(request);
            if (!user) {
              sendJson(response, 401, { error: "Invalid session" });
              return;
            }
            const nextState = body.state as AppSnapshot;
            const currentState = await readAppState(user.id);
            await writeAppState(user.id, {
              ...nextState,
              diaryItems: nextState.diaryItems ?? currentState.diaryItems ?? [],
              sourceConnections: nextState.sourceConnections ?? currentState.sourceConnections,
            });
            sendJson(response, 200, { ok: true });
            return;
          }

          sendJson(response, 405, { error: "Method not allowed" });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "App state request failed" });
        }
      });

      server.middlewares.use("/api/source-connections", async (request, response) => {
        try {
          if (request.method === "GET") {
            const user = await getAuthenticatedUser(request);
            if (!user) {
              sendJson(response, 401, { error: "Invalid session" });
              return;
            }
            sendJson(response, 200, { connections: await readSourceConnections(user.id) });
            return;
          }

          if (request.method === "PUT") {
            const body = await readJsonBody(request);
            const user = await getAuthenticatedUser(request);
            if (!user) {
              sendJson(response, 401, { error: "Invalid session" });
              return;
            }
            const connections = Array.isArray(body.connections) ? (body.connections as SourceConnection[]) : [];
            await writeSourceConnections(connections, user.id);
            sendJson(response, 200, { connections });
            return;
          }

          sendJson(response, 405, { error: "Method not allowed" });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "Source connection save failed" });
        }
      });

      server.middlewares.use("/api/diary", async (request, response) => {
        try {
          const user = await getAuthenticatedUser(request);
          if (!user) {
            sendJson(response, 401, { error: "Invalid session" });
            return;
          }

          if (request.method === "GET") {
            const state = await readAppState(user.id);
            sendJson(response, 200, { items: state.diaryItems ?? [] });
            return;
          }

          if (request.method === "PUT") {
            const body = await readJsonBody(request);
            const items = Array.isArray(body.items) ? (body.items as DiaryItem[]) : [];
            const state = await readAppState(user.id);
            await writeAppState(user.id, { ...state, diaryItems: items });
            sendJson(response, 200, { items });
            return;
          }

          sendJson(response, 405, { error: "Method not allowed" });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "Diary request failed" });
        }
      });

      server.middlewares.use("/api/todoist/sync", async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { error: "Method not allowed" });
          return;
        }

        try {
          const body = await readJsonBody(request);
          const user = await getAuthenticatedUser(request);
          if (!user) {
            sendJson(response, 401, { error: "Invalid session" });
            return;
          }
          const connection = await getConnection(body.connectionId, user.id);
          const token = requireString(body.token ?? connection?.settings.token);
          const results = [];
          let cursor: string | null | undefined;
          const timeoutMs = syncTimeoutMs();

          if (!token) {
            sendJson(response, 400, { error: "Missing Todoist token" });
            return;
          }

          logSync("todoist sync start", { connectionId: connection?.id, timeoutMs });
          do {
            const url = new URL("https://api.todoist.com/api/v1/tasks/filter");
            url.searchParams.set("query", "all");
            url.searchParams.set("limit", "200");
            if (cursor) url.searchParams.set("cursor", cursor);

            const apiResponse = await fetch(url, {
              headers: {
                Authorization: `Bearer ${token}`,
              },
              signal: AbortSignal.timeout(timeoutMs),
            });

            logSync("todoist sync response", { connectionId: connection?.id, status: apiResponse.status });

            if (!apiResponse.ok) {
              sendJson(response, apiResponse.status, { error: `Todoist sync failed (${apiResponse.status})` });
              return;
            }

            const page = await apiResponse.json();
            results.push(...(page.results ?? []));
            cursor = page.next_cursor;
          } while (cursor);

          logSync("todoist sync complete", { connectionId: connection?.id, count: results.length });
          sendJson(response, 200, { tasks: results });
        } catch (error) {
          const message = syncError(error, "Todoist sync failed");
          logSync("todoist sync error", { error: message, details: errorDetails(error) });
          sendJson(response, 500, { error: message });
        }
      });

      server.middlewares.use("/api/todoist/task-action", async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { error: "Method not allowed" });
          return;
        }

        try {
          const body = await readJsonBody(request);
          const user = await getAuthenticatedUser(request);
          if (!user) {
            sendJson(response, 401, { error: "Invalid session" });
            return;
          }

          const connection = await getConnection(body.connectionId, user.id);
          const token = requireString(connection?.settings.token);
          const taskId = requireString(body.taskId);
          const action = requireString(body.action);
          const state = requireString(body.state);
          if (!token || !taskId) {
            sendJson(response, 400, { error: "Missing Todoist task credentials" });
            return;
          }

          const endpoint =
            action === "delete"
              ? `https://api.todoist.com/api/v1/tasks/${encodeURIComponent(taskId)}`
              : `https://api.todoist.com/api/v1/tasks/${encodeURIComponent(taskId)}/${state === "Done" ? "close" : "reopen"}`;
          const apiResponse = await fetch(endpoint, {
            method: action === "delete" ? "DELETE" : "POST",
            headers: {
              Authorization: `Bearer ${token}`,
            },
            signal: AbortSignal.timeout(10000),
          });

          if (!apiResponse.ok) {
            sendJson(response, apiResponse.status, { error: `Todoist task update failed (${apiResponse.status})` });
            return;
          }

          sendJson(response, 200, { ok: true });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "Todoist task update failed" });
        }
      });

      server.middlewares.use("/api/jira/sync", async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { error: "Method not allowed" });
          return;
        }

        try {
          const body = await readJsonBody(request);
          const user = await getAuthenticatedUser(request);
          if (!user) {
            sendJson(response, 401, { error: "Invalid session" });
            return;
          }
          const connection = await getConnection(body.connectionId, user.id);
          const siteUrl = normalizeSiteUrl(requireString(body.siteUrl ?? connection?.settings.siteUrl));
          const email = requireString(body.email ?? connection?.settings.email);
          const apiToken = requireString(body.apiToken ?? connection?.settings.apiToken);
          const jql = requireString(body.jql ?? connection?.settings.jql) || "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC";
          const issues = [];
          let nextPageToken: string | undefined;
          let isLast = false;
          const timeoutMs = syncTimeoutMs();

          if (!siteUrl || !email || !apiToken) {
            sendJson(response, 400, { error: "Missing Jira credentials" });
            return;
          }

          const authHeader = `Basic ${Buffer.from(`${email}:${apiToken}`).toString("base64")}`;
          logSync("jira auth start", { connectionId: connection?.id, siteUrl, timeoutMs });
          const authResponse = await fetch(`${siteUrl}/rest/api/3/myself`, {
            headers: {
              Accept: "application/json",
              Authorization: authHeader,
            },
            signal: AbortSignal.timeout(timeoutMs),
          });

          logSync("jira auth response", { connectionId: connection?.id, status: authResponse.status });

          if (!authResponse.ok) {
            sendJson(response, authResponse.status, { error: `Jira credentials rejected (${authResponse.status})` });
            return;
          }

          while (!isLast) {
            logSync("jira page start", { connectionId: connection?.id, nextPageToken: Boolean(nextPageToken) });
            const apiResponse = await fetch(`${siteUrl}/rest/api/3/search/jql`, {
              method: "POST",
              headers: {
                Accept: "application/json",
                Authorization: authHeader,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                fields: ["summary", "description", "duedate", "labels", "priority", "project", "status"],
                jql,
                maxResults: 100,
                nextPageToken,
              }),
              signal: AbortSignal.timeout(timeoutMs),
            });

            logSync("jira page response", { connectionId: connection?.id, status: apiResponse.status });

            if (!apiResponse.ok) {
              sendJson(response, apiResponse.status, { error: `Jira sync failed (${apiResponse.status})` });
              return;
            }

            const page = await apiResponse.json();
            issues.push(...(page.issues ?? []));
            logSync("jira page parsed", { connectionId: connection?.id, pageCount: page.issues?.length ?? 0, totalCount: issues.length });
            isLast = page.isLast ?? !page.nextPageToken;
            nextPageToken = page.nextPageToken;
          }

          logSync("jira sync complete", { connectionId: connection?.id, count: issues.length });
          sendJson(response, 200, { issues });
        } catch (error) {
          const message = syncError(error, "Jira sync failed");
          logSync("jira sync error", { error: message, details: errorDetails(error) });
          sendJson(response, 500, { error: message });
        }
      });

      server.middlewares.use("/api/jira/task-action", async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { error: "Method not allowed" });
          return;
        }

        try {
          const body = await readJsonBody(request);
          const user = await getAuthenticatedUser(request);
          if (!user) {
            sendJson(response, 401, { error: "Invalid session" });
            return;
          }

          const connection = await getConnection(body.connectionId, user.id);
          const siteUrl = normalizeSiteUrl(requireString(connection?.settings.siteUrl));
          const email = requireString(connection?.settings.email);
          const apiToken = requireString(connection?.settings.apiToken);
          const issueKey = requireString(body.issueKey);
          const action = requireString(body.action);
          const state = requireString(body.state);
          const stateMap: Record<string, string> = {
            Todo: requireString(connection?.settings.todoStateName) || "To Do",
            "In Progress": requireString(connection?.settings.inProgressStateName) || "In Progress",
            Done: requireString(connection?.settings.doneStateName) || "Done",
          };

          if (!siteUrl || !email || !apiToken || !issueKey) {
            sendJson(response, 400, { error: "Missing Jira task credentials" });
            return;
          }

          const authHeader = `Basic ${Buffer.from(`${email}:${apiToken}`).toString("base64")}`;
          if (action === "delete") {
            const deleteResponse = await fetch(`${siteUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}`, {
              method: "DELETE",
              headers: {
                Accept: "application/json",
                Authorization: authHeader,
              },
              signal: AbortSignal.timeout(10000),
            });

            if (!deleteResponse.ok) {
              sendJson(response, deleteResponse.status, { error: `Jira delete failed (${deleteResponse.status})` });
              return;
            }

            sendJson(response, 200, { ok: true });
            return;
          }

          const targetStatus = stateMap[state];
          if (!targetStatus) {
            sendJson(response, 400, { error: "Unsupported Jira state" });
            return;
          }

          const transitionsResponse = await fetch(`${siteUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`, {
            headers: {
              Accept: "application/json",
              Authorization: authHeader,
            },
            signal: AbortSignal.timeout(10000),
          });

          if (!transitionsResponse.ok) {
            sendJson(response, transitionsResponse.status, { error: `Jira transition lookup failed (${transitionsResponse.status})` });
            return;
          }

          const transitionsPayload = await transitionsResponse.json();
          const transition = (transitionsPayload.transitions ?? []).find(
            (item: { id?: string; name?: string }) => item.name?.toLowerCase() === targetStatus.toLowerCase(),
          );
          if (!transition?.id) {
            sendJson(response, 409, { error: `No Jira transition to "${targetStatus}"` });
            return;
          }

          const transitionResponse = await fetch(`${siteUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`, {
            method: "POST",
            headers: {
              Accept: "application/json",
              Authorization: authHeader,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ transition: { id: transition.id } }),
            signal: AbortSignal.timeout(10000),
          });

          if (!transitionResponse.ok) {
            sendJson(response, transitionResponse.status, { error: `Jira transition failed (${transitionResponse.status})` });
            return;
          }

          sendJson(response, 200, { ok: true });
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : "Jira task update failed" });
        }
      });
    },
  };
}

export default defineConfig({
  server: {
    allowedHosts: allowedHostsFromEnv(),
    cors: corsFromEnv(),
  },
  plugins: [react(), apiProxyPlugin()],
});
