import { defaultPlacements, defaultSections, defaultSourceConnections, defaultUserPreferences, seedTasks } from "../data/seed";
import type { AppSnapshot, DiaryItem, Section, SourceConnection, TaskPlacement, TodoTask, User, UserPreferences } from "../types";

const dbName = "unifytasks-local-ordering";
const dbVersion = 3;

const stores = {
  sections: "sections",
  placements: "placements",
  sourceTasks: "sourceTasks",
  sourceConnections: "sourceConnections",
  syncRuns: "syncRuns",
} as const;

const sessionTokenKey = "unifytasks-session-token";

export function getSessionToken() {
  return window.localStorage.getItem(sessionTokenKey) ?? "";
}

function setSessionToken(token: string) {
  window.localStorage.setItem(sessionTokenKey, token);
}

export function clearSessionToken() {
  window.localStorage.removeItem(sessionTokenKey);
}

export function authHeaders(): Record<string, string> {
  const token = getSessionToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function loadUsers(): Promise<User[]> {
  const response = await fetch("/api/users");
  if (!response.ok) throw new Error("User load failed");
  const payload = await response.json();
  return payload.hasUsers ? [{ id: "__hidden__", name: "", createdAt: "", hasPassword: true }] : [];
}

export async function loadCurrentSession(): Promise<User | undefined> {
  const token = getSessionToken();
  if (!token) return undefined;
  const response = await fetch("/api/session", {
    headers: authHeaders(),
  });
  if (!response.ok) {
    clearSessionToken();
    return undefined;
  }
  const payload = await response.json();
  return payload.user;
}

export async function createUser(name: string, password: string): Promise<User> {
  const response = await fetch("/api/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, password }),
  });
  if (!response.ok) throw new Error("User create failed");
  const payload = await response.json();
  if (payload.token) setSessionToken(payload.token);
  return payload.user;
}

export async function loginUser(identifier: string, password: string): Promise<User> {
  const response = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier, password }),
  });
  if (!response.ok) throw new Error("Login failed");
  const payload = await response.json();
  if (payload.token) setSessionToken(payload.token);
  return payload.user;
}

export async function updateAccount(payload: {
  name: string;
  username?: string;
  email?: string;
  currentPassword?: string;
  newPassword?: string;
}): Promise<User> {
  const response = await fetch("/api/account", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("Account update failed");
  const body = await response.json();
  return body.user;
}

export async function exportBackup() {
  const response = await fetch("/api/backup", {
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error("Backup export failed");
  return response.json();
}

export async function restoreBackup(backup: unknown): Promise<AppSnapshot> {
  const response = await fetch("/api/backup", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(backup),
  });
  if (!response.ok) throw new Error("Backup restore failed");
  const body = await response.json();
  return body.appState;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, dbVersion);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(stores.sections)) db.createObjectStore(stores.sections, { keyPath: "id" });
      if (!db.objectStoreNames.contains(stores.placements)) db.createObjectStore(stores.placements, { keyPath: "taskId" });
      if (!db.objectStoreNames.contains(stores.sourceTasks)) db.createObjectStore(stores.sourceTasks, { keyPath: "id" });
      if (!db.objectStoreNames.contains(stores.sourceConnections)) db.createObjectStore(stores.sourceConnections, { keyPath: "id" });
      if (!db.objectStoreNames.contains(stores.syncRuns)) db.createObjectStore(stores.syncRuns, { keyPath: "id" });
    };

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function readAll<T>(storeName: string): Promise<T[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readonly");
    const store = transaction.objectStore(storeName);
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result as T[]);
    transaction.oncomplete = () => db.close();
  });
}

async function replaceStore<T>(storeName: string, items: T[]): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    const store = transaction.objectStore(storeName);
    store.clear();
    items.forEach((item) => store.put(item));
    transaction.onerror = () => reject(transaction.error);
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
  });
}

export async function loadLocalSnapshot(): Promise<AppSnapshot> {
  const [savedSections, savedPlacements, localSourceConnections, serverSourceConnections, savedSourceTasks] = await Promise.all([
    readAll<Section>(stores.sections),
    readAll<TaskPlacement>(stores.placements),
    readAll<SourceConnection>(stores.sourceConnections),
    loadSourceConnections(),
    readAll<TodoTask>(stores.sourceTasks),
  ]);

  const savedSectionIds = new Set(savedSections.map((section) => section.id));
  const missingSections = defaultSections.filter((section) => !savedSectionIds.has(section.id));
  const sections =
    savedSections.length > 0
      ? [...savedSections, ...missingSections].sort((a, b) => a.sort - b.sort)
      : defaultSections;
  const placements = savedPlacements.length > 0 ? savedPlacements : defaultPlacements;
  const sourceConnections = mergeServerAndLocalConnections(serverSourceConnections, localSourceConnections);
  const mockEnabled = sourceConnections.some((connection) => connection.sourceId === "mock" && connection.enabled);
  const seedTaskIds = new Set(seedTasks.map((task) => task.id));
  const tasks = mockEnabled ? savedSourceTasks : savedSourceTasks.filter((task) => !seedTaskIds.has(task.id));

  if (savedSections.length === 0) await replaceStore(stores.sections, defaultSections);
  if (missingSections.length > 0) await replaceStore(stores.sections, sections);
  if (savedPlacements.length === 0) await replaceStore(stores.placements, defaultPlacements);

  const localSnapshot = { tasks, sections, placements, sourceConnections, preferences: defaultUserPreferences };
  if (!getSessionToken()) return localSnapshot;

  try {
    const response = await fetch("/api/app-state", {
      headers: authHeaders(),
    });
    if (!response.ok) throw new Error("Server app state load failed");
    const serverSnapshot = (await response.json()) as AppSnapshot;
    const shouldMigrateLocalState =
      (serverSnapshot.tasks?.length ?? 0) === 0 &&
      (localSnapshot.tasks.length > 0 ||
        localSnapshot.placements.length !== defaultPlacements.length ||
        localSourceConnections.length > 0);

    if (shouldMigrateLocalState) {
      await saveAppSnapshot(localSnapshot);
      return localSnapshot;
    }

    return serverSnapshot;
  } catch {
    return localSnapshot;
  }
}

function isSecretLike(key: string) {
  const normalized = key.toLowerCase();
  return normalized.includes("token") || normalized.includes("secret") || normalized.includes("password");
}

function isMaskedOrEmpty(value: string | undefined) {
  return !value || value.includes("•");
}

function hasRealSecret(connection: SourceConnection) {
  return Object.entries(connection.settings).some(([key, value]) => isSecretLike(key) && !isMaskedOrEmpty(value));
}

function mergeServerAndLocalConnections(serverConnections: SourceConnection[], localConnections: SourceConnection[]) {
  const merged = new Map(serverConnections.map((connection) => [connection.id, connection]));

  localConnections.forEach((localConnection) => {
    const serverConnection = merged.get(localConnection.id);
    if (!serverConnection) {
      if (localConnection.sourceId === "mock" || hasRealSecret(localConnection)) {
        merged.set(localConnection.id, localConnection);
      }
      return;
    }

    const settings = { ...serverConnection.settings };
    Object.entries(localConnection.settings).forEach(([key, value]) => {
      if (isSecretLike(key) && isMaskedOrEmpty(settings[key]) && !isMaskedOrEmpty(value)) {
        settings[key] = value;
      }
    });
    merged.set(localConnection.id, { ...serverConnection, settings });
  });

  return [...merged.values()];
}

export async function loadSourceConnections() {
  try {
    const response = await fetch("/api/source-connections", {
      headers: authHeaders(),
    });
    if (!response.ok) throw new Error("Source connection load failed");
    const payload = await response.json();
    return (payload.connections ?? defaultSourceConnections) as SourceConnection[];
  } catch {
    return defaultSourceConnections;
  }
}

export function saveSections(sections: Section[]) {
  return replaceStore(stores.sections, sections).then(() => saveAppStatePatch({ sections }));
}

export function savePlacements(placements: TaskPlacement[]) {
  return replaceStore(stores.placements, placements).then(() => saveAppStatePatch({ placements }));
}

export function saveSourceTasks(tasks: AppSnapshot["tasks"]) {
  return replaceStore(stores.sourceTasks, tasks).then(() => saveAppStatePatch({ tasks }));
}

export function saveSourceConnections(connections: SourceConnection[]) {
  return fetch("/api/source-connections", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify({ connections }),
  }).then((response) => {
    if (!response.ok) throw new Error("Source connection save failed");
  });
}

export async function loadDiaryItems(): Promise<DiaryItem[]> {
  const response = await fetch("/api/diary", {
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error("Diary load failed");
  const payload = await response.json();
  return payload.items ?? [];
}

export async function saveDiaryItems(items: DiaryItem[]) {
  const response = await fetch("/api/diary", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify({ items }),
  });
  if (!response.ok) throw new Error("Diary save failed");
}

export function savePreferences(preferences: UserPreferences) {
  return saveAppStatePatch({ preferences });
}

async function saveAppStatePatch(patch: Partial<AppSnapshot>) {
  if (!getSessionToken()) return;
  const current = await loadServerAppSnapshot();
  await saveAppSnapshot({ ...current, ...patch });
}

async function loadServerAppSnapshot(): Promise<AppSnapshot> {
  const response = await fetch("/api/app-state", {
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error("Server app state load failed");
  return response.json();
}

export async function saveAppSnapshot(snapshot: AppSnapshot) {
  if (!getSessionToken()) return;
  const response = await fetch("/api/app-state", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify({ state: snapshot }),
  });
  if (!response.ok) throw new Error("Server app state save failed");
}
