import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defaultPlacements, defaultSections, defaultSourceConnections, defaultUserPreferences } from "../data/seed";
import type { AppSnapshot, DiaryItem, Section, SourceConnection, TaskPlacement, TodoTask, User, UserPreferences } from "../types";

type StoredUser = User & {
  passwordSalt?: string;
  passwordHash?: string;
};

type Session = {
  token: string;
  userId: string;
  createdAt: string;
};

type SqliteValue = string | number | null;

type Statement = {
  run: (...values: SqliteValue[]) => unknown;
  get: (...values: SqliteValue[]) => Record<string, unknown> | undefined;
  all: (...values: SqliteValue[]) => Record<string, unknown>[];
};

type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => Statement;
  close: () => void;
};

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};

const localDir = join(process.cwd(), ".local");
const usersPath = join(localDir, "users.json");
const sessionsPath = join(localDir, "sessions.json");
const userDataDir = join(localDir, "users");
const dbPath = join(localDir, "unifytasks.sqlite");

let db: SqliteDatabase | undefined;

function openDb() {
  if (!db) {
    mkdirSync(dirname(dbPath), { recursive: true });
    db = new DatabaseSync(dbPath);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA journal_mode = WAL");
    createSchema(db);
    migrateLegacyJson(db);
  }
  return db;
}

function createSchema(database: SqliteDatabase) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      username TEXT,
      email TEXT,
      created_at TEXT NOT NULL,
      password_salt TEXT,
      password_hash TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sections (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      sort INTEGER NOT NULL,
      PRIMARY KEY (user_id, id)
    );

    CREATE TABLE IF NOT EXISTS placements (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL,
      section_id TEXT NOT NULL,
      sort INTEGER NOT NULL,
      PRIMARY KEY (user_id, task_id)
    );

    CREATE TABLE IF NOT EXISTS source_connections (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      status TEXT NOT NULL,
      last_sync TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    );

    CREATE TABLE IF NOT EXISTS source_connection_settings (
      user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (user_id, connection_id, key),
      FOREIGN KEY (user_id, connection_id) REFERENCES source_connections(user_id, id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tasks (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      title TEXT NOT NULL,
      priority TEXT NOT NULL,
      due TEXT NOT NULL,
      project TEXT NOT NULL,
      notes TEXT NOT NULL,
      url TEXT NOT NULL,
      state TEXT NOT NULL,
      completed INTEGER,
      PRIMARY KEY (user_id, id)
    );

    CREATE TABLE IF NOT EXISTS task_labels (
      user_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      label TEXT NOT NULL,
      sort INTEGER NOT NULL,
      PRIMARY KEY (user_id, task_id, sort),
      FOREIGN KEY (user_id, task_id) REFERENCES tasks(user_id, id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS diary_items (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      type TEXT NOT NULL,
      date TEXT NOT NULL,
      sort INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      text TEXT NOT NULL,
      completed INTEGER,
      note_state TEXT,
      task_id TEXT,
      task_title TEXT,
      source_id TEXT,
      connection_id TEXT,
      task_url TEXT,
      PRIMARY KEY (user_id, id)
    );

    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (user_id, key)
    );
  `);
  ensureColumn(database, "users", "username", "TEXT");
  ensureColumn(database, "users", "email", "TEXT");
  ensureColumn(database, "diary_items", "completed", "INTEGER");
  ensureColumn(database, "diary_items", "note_state", "TEXT");
}

function ensureColumn(database: SqliteDatabase, table: string, column: string, definition: string) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((row) => rowString(row, "name") === column)) return;
  database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function readJsonFile<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function migrateLegacyJson(database: SqliteDatabase) {
  const migrated = database.prepare("SELECT value FROM meta WHERE key = ?").get("legacy_json_migrated");
  if (migrated) return;

  database.exec("BEGIN");
  try {
    const users = readJsonFile<StoredUser[]>(usersPath, []);
    const sessions = readJsonFile<Session[]>(sessionsPath, []);

    users.forEach((user) => writeUserRow(database, user));
    sessions.forEach((session) => writeSessionRow(database, session));

    users.forEach((user) => {
      const statePath = join(userDataDir, `${user.id}.json`);
      const state = existsSync(statePath) ? readJsonFile<AppSnapshot>(statePath, defaultAppState()) : defaultAppState();
      writeAppStateRows(database, user.id, state);
    });

    database.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run("legacy_json_migrated", new Date().toISOString());
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function defaultAppState(): AppSnapshot {
  return {
    tasks: [],
    sections: defaultSections,
    placements: defaultPlacements,
    sourceConnections: defaultSourceConnections,
    diaryItems: [],
    preferences: defaultPreferences(),
  };
}

function defaultPreferences(): UserPreferences {
  return defaultUserPreferences;
}

function hashPassword(password: string, salt = randomBytes(16).toString("hex")) {
  return {
    passwordSalt: salt,
    passwordHash: pbkdf2Sync(password, salt, 120_000, 32, "sha256").toString("hex"),
  };
}

export function verifyPassword(password: string, user: StoredUser) {
  if (!user.passwordSalt || !user.passwordHash) return false;
  const candidate = pbkdf2Sync(password, user.passwordSalt, 120_000, 32, "sha256");
  const stored = Buffer.from(user.passwordHash, "hex");
  return stored.length === candidate.length && timingSafeEqual(stored, candidate);
}

export function safeUser(user: StoredUser): User {
  const email = user.email?.trim().toLowerCase();
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    avatarUrl: email ? `https://www.gravatar.com/avatar/${createHash("md5").update(email).digest("hex")}?d=identicon&s=96` : undefined,
    createdAt: user.createdAt,
    hasPassword: Boolean(user.passwordHash),
  };
}

function writeUserRow(database: SqliteDatabase, user: StoredUser) {
  database
    .prepare(
      `INSERT INTO users (id, name, username, email, created_at, password_salt, password_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         username = excluded.username,
         email = excluded.email,
         created_at = excluded.created_at,
         password_salt = excluded.password_salt,
         password_hash = excluded.password_hash`,
    )
    .run(user.id, user.name, user.username ?? null, user.email ?? null, user.createdAt, user.passwordSalt ?? null, user.passwordHash ?? null);
}

function writeSessionRow(database: SqliteDatabase, session: Session) {
  database
    .prepare(
      `INSERT INTO sessions (token, user_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, created_at = excluded.created_at`,
    )
    .run(session.token, session.userId, session.createdAt);
}

function rowString(row: Record<string, unknown>, key: string) {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function rowNumber(row: Record<string, unknown>, key: string) {
  const value = row[key];
  return typeof value === "number" ? value : Number(value ?? 0);
}

function rowBool(row: Record<string, unknown>, key: string) {
  return rowNumber(row, key) === 1;
}

function normalizeBoolean(value: boolean | undefined) {
  return value === undefined ? null : value ? 1 : 0;
}

function readSections(database: SqliteDatabase, userId: string): Section[] {
  return database
    .prepare("SELECT id, name, sort FROM sections WHERE user_id = ? ORDER BY sort, id")
    .all(userId)
    .map((row) => ({ id: rowString(row, "id"), name: rowString(row, "name"), sort: rowNumber(row, "sort") }));
}

function readPlacements(database: SqliteDatabase, userId: string): TaskPlacement[] {
  return database
    .prepare("SELECT task_id, section_id, sort FROM placements WHERE user_id = ? ORDER BY sort, task_id")
    .all(userId)
    .map((row) => ({
      taskId: rowString(row, "task_id"),
      sectionId: rowString(row, "section_id"),
      sort: rowNumber(row, "sort"),
    }));
}

function readTasks(database: SqliteDatabase, userId: string): TodoTask[] {
  const labelRows = database
    .prepare("SELECT task_id, label FROM task_labels WHERE user_id = ? ORDER BY task_id, sort")
    .all(userId);
  const labelsByTask = new Map<string, string[]>();
  labelRows.forEach((row) => {
    const taskId = rowString(row, "task_id");
    labelsByTask.set(taskId, [...(labelsByTask.get(taskId) ?? []), rowString(row, "label")]);
  });

  return database
    .prepare(
      `SELECT id, external_id, source_id, connection_id, title, priority, due, project, notes, url, state, completed
       FROM tasks WHERE user_id = ? ORDER BY id`,
    )
    .all(userId)
    .map((row) => {
      const completed = row.completed === null ? undefined : rowBool(row, "completed");
      return {
        id: rowString(row, "id"),
        externalId: rowString(row, "external_id"),
        sourceId: rowString(row, "source_id") as TodoTask["sourceId"],
        connectionId: rowString(row, "connection_id"),
        title: rowString(row, "title"),
        priority: rowString(row, "priority") as TodoTask["priority"],
        due: rowString(row, "due"),
        project: rowString(row, "project"),
        labels: labelsByTask.get(rowString(row, "id")) ?? [],
        notes: rowString(row, "notes"),
        url: rowString(row, "url"),
        state: rowString(row, "state") as TodoTask["state"],
        completed,
      };
    });
}

function readSourceConnectionsFromDb(database: SqliteDatabase, userId: string): SourceConnection[] {
  const settingRows = database
    .prepare("SELECT connection_id, key, value FROM source_connection_settings WHERE user_id = ? ORDER BY key")
    .all(userId);
  const settingsByConnection = new Map<string, Record<string, string>>();
  settingRows.forEach((row) => {
    const connectionId = rowString(row, "connection_id");
    settingsByConnection.set(connectionId, {
      ...(settingsByConnection.get(connectionId) ?? {}),
      [rowString(row, "key")]: rowString(row, "value"),
    });
  });

  return database
    .prepare(
      `SELECT id, source_id, display_name, enabled, status, last_sync
       FROM source_connections WHERE user_id = ? ORDER BY source_id, display_name, id`,
    )
    .all(userId)
    .map((row) => ({
      id: rowString(row, "id"),
      sourceId: rowString(row, "source_id") as SourceConnection["sourceId"],
      displayName: rowString(row, "display_name"),
      enabled: rowBool(row, "enabled"),
      status: rowString(row, "status") as SourceConnection["status"],
      lastSync: rowString(row, "last_sync"),
      settings: settingsByConnection.get(rowString(row, "id")) ?? {},
    }));
}

function readDiaryItemsFromDb(database: SqliteDatabase, userId: string): DiaryItem[] {
  return database
    .prepare(
      `SELECT id, type, date, sort, created_at, text, completed, note_state, task_id, task_title, source_id, connection_id, task_url
       FROM diary_items WHERE user_id = ? ORDER BY date DESC, sort, created_at`,
    )
    .all(userId)
    .map((row) => ({
      id: rowString(row, "id"),
      type: rowString(row, "type") as DiaryItem["type"],
      date: rowString(row, "date"),
      sort: rowNumber(row, "sort"),
      createdAt: rowString(row, "created_at"),
      text: rowString(row, "text"),
      completed: row.completed === null ? undefined : rowBool(row, "completed"),
      noteState: (rowString(row, "note_state") || (rowBool(row, "completed") ? "checked" : undefined)) as DiaryItem["noteState"],
      taskId: rowString(row, "task_id") || undefined,
      taskTitle: rowString(row, "task_title") || undefined,
      sourceId: (rowString(row, "source_id") || undefined) as DiaryItem["sourceId"],
      connectionId: rowString(row, "connection_id") || undefined,
      taskUrl: rowString(row, "task_url") || undefined,
    }));
}

function readPreferences(database: SqliteDatabase, userId: string): UserPreferences {
  const rows = database.prepare("SELECT key, value FROM user_preferences WHERE user_id = ?").all(userId);
  const saved = Object.fromEntries(rows.map((row) => [rowString(row, "key"), rowString(row, "value")]));
  return {
    diaryDayOrder:
      saved.diaryDayOrder === "oldest-first" || saved.diaryDayOrder === "newest-first"
        ? saved.diaryDayOrder
        : "newest-first",
    diaryEntryOrder:
      saved.diaryEntryOrder === "oldest-first" || saved.diaryEntryOrder === "newest-first"
        ? saved.diaryEntryOrder
        : "newest-first",
    diaryNewItemPosition:
      saved.diaryNewItemPosition === "last" || saved.diaryNewItemPosition === "first" ? saved.diaryNewItemPosition : "first",
  };
}

function deleteUserStateRows(database: SqliteDatabase, userId: string) {
  database.prepare("DELETE FROM task_labels WHERE user_id = ?").run(userId);
  database.prepare("DELETE FROM tasks WHERE user_id = ?").run(userId);
  database.prepare("DELETE FROM placements WHERE user_id = ?").run(userId);
  database.prepare("DELETE FROM sections WHERE user_id = ?").run(userId);
  database.prepare("DELETE FROM source_connection_settings WHERE user_id = ?").run(userId);
  database.prepare("DELETE FROM source_connections WHERE user_id = ?").run(userId);
  database.prepare("DELETE FROM diary_items WHERE user_id = ?").run(userId);
  database.prepare("DELETE FROM user_preferences WHERE user_id = ?").run(userId);
}

function writeAppStateRows(database: SqliteDatabase, userId: string, state: AppSnapshot) {
  deleteUserStateRows(database, userId);
  writeSectionsRows(database, userId, state.sections ?? []);
  writePlacementsRows(database, userId, state.placements ?? []);
  writeSourceConnectionRows(database, userId, state.sourceConnections ?? []);
  writeTaskRows(database, userId, state.tasks ?? []);
  writeDiaryRows(database, userId, state.diaryItems ?? []);
  writePreferenceRows(database, userId, state.preferences ?? defaultPreferences());
}

function writeSectionsRows(database: SqliteDatabase, userId: string, sections: Section[]) {
  const statement = database.prepare("INSERT INTO sections (user_id, id, name, sort) VALUES (?, ?, ?, ?)");
  sections.forEach((section) => statement.run(userId, section.id, section.name, section.sort));
}

function writePlacementsRows(database: SqliteDatabase, userId: string, placements: TaskPlacement[]) {
  const statement = database.prepare("INSERT INTO placements (user_id, task_id, section_id, sort) VALUES (?, ?, ?, ?)");
  placements.forEach((placement) => statement.run(userId, placement.taskId, placement.sectionId, placement.sort));
}

function writeSourceConnectionRows(database: SqliteDatabase, userId: string, connections: SourceConnection[]) {
  const connectionStatement = database.prepare(
    `INSERT INTO source_connections (user_id, id, source_id, display_name, enabled, status, last_sync)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const settingStatement = database.prepare(
    "INSERT INTO source_connection_settings (user_id, connection_id, key, value) VALUES (?, ?, ?, ?)",
  );
  connections.forEach((connection) => {
    connectionStatement.run(
      userId,
      connection.id,
      connection.sourceId,
      connection.displayName,
      connection.enabled ? 1 : 0,
      connection.status,
      connection.lastSync,
    );
    Object.entries(connection.settings).forEach(([key, value]) => {
      settingStatement.run(userId, connection.id, key, value);
    });
  });
}

function writeTaskRows(database: SqliteDatabase, userId: string, tasks: TodoTask[]) {
  const taskStatement = database.prepare(
    `INSERT INTO tasks
      (user_id, id, external_id, source_id, connection_id, title, priority, due, project, notes, url, state, completed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const labelStatement = database.prepare("INSERT INTO task_labels (user_id, task_id, label, sort) VALUES (?, ?, ?, ?)");
  tasks.forEach((task) => {
    taskStatement.run(
      userId,
      task.id,
      task.externalId,
      task.sourceId,
      task.connectionId,
      task.title,
      task.priority,
      task.due,
      task.project,
      task.notes,
      task.url,
      task.state,
      normalizeBoolean(task.completed),
    );
    task.labels.forEach((label, index) => labelStatement.run(userId, task.id, label, index));
  });
}

function writeDiaryRows(database: SqliteDatabase, userId: string, items: DiaryItem[]) {
  const statement = database.prepare(
    `INSERT INTO diary_items
      (user_id, id, type, date, sort, created_at, text, completed, note_state, task_id, task_title, source_id, connection_id, task_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  items.forEach((item) => {
    statement.run(
      userId,
      item.id,
      item.type,
      item.date,
      item.sort,
      item.createdAt,
      item.text,
      normalizeBoolean(item.noteState === "checked" || item.completed),
      item.noteState ?? (item.completed ? "checked" : null),
      item.taskId ?? null,
      item.taskTitle ?? null,
      item.sourceId ?? null,
      item.connectionId ?? null,
      item.taskUrl ?? null,
    );
  });
}

function writePreferenceRows(database: SqliteDatabase, userId: string, preferences: UserPreferences) {
  const statement = database.prepare("INSERT INTO user_preferences (user_id, key, value) VALUES (?, ?, ?)");
  Object.entries(preferences).forEach(([key, value]) => {
    statement.run(userId, key, value);
  });
}

function isSecretLike(key: string) {
  const normalized = key.toLowerCase();
  return normalized.includes("token") || normalized.includes("secret") || normalized.includes("password");
}

function isMaskedOrEmpty(value: string | undefined) {
  return !value || value.includes("•");
}

function mergeSourceConnectionSecrets(primary: SourceConnection[], fallback: SourceConnection[]) {
  const merged = new Map(primary.map((connection) => [connection.id, connection]));

  fallback.forEach((fallbackConnection) => {
    const current = merged.get(fallbackConnection.id);
    if (!current) {
      merged.set(fallbackConnection.id, fallbackConnection);
      return;
    }

    const settings = { ...current.settings };
    Object.entries(fallbackConnection.settings).forEach(([key, value]) => {
      if (isSecretLike(key) && isMaskedOrEmpty(settings[key]) && !isMaskedOrEmpty(value)) {
        settings[key] = value;
      }
    });
    merged.set(current.id, { ...current, settings });
  });

  return [...merged.values()];
}

function preserveSourceConnectionSecrets(primary: SourceConnection[], fallback: SourceConnection[]) {
  const fallbackById = new Map(fallback.map((connection) => [connection.id, connection]));
  return primary.map((connection) => {
    const fallbackConnection = fallbackById.get(connection.id);
    if (!fallbackConnection) return connection;

    const settings = { ...connection.settings };
    Object.entries(fallbackConnection.settings).forEach(([key, value]) => {
      if (isSecretLike(key) && isMaskedOrEmpty(settings[key]) && !isMaskedOrEmpty(value)) {
        settings[key] = value;
      }
    });
    return { ...connection, settings };
  });
}

function hasRealSecret(connection: SourceConnection) {
  return Object.entries(connection.settings).some(([key, value]) => isSecretLike(key) && !isMaskedOrEmpty(value));
}

function normalizeStoredSourceConnections(connections: SourceConnection[]) {
  const retiredSeedIds = new Set(["todoist-work", "todoist-personal", "jira-acme", "jira-client", "reminders-local"]);
  return connections.filter((connection) => {
    if (retiredSeedIds.has(connection.id) && !hasRealSecret(connection)) return false;
    return true;
  });
}

export async function readUsers(): Promise<StoredUser[]> {
  const database = openDb();
  return database
    .prepare("SELECT id, name, username, email, created_at, password_salt, password_hash FROM users ORDER BY created_at, id")
    .all()
    .map((row) => ({
      id: rowString(row, "id"),
      name: rowString(row, "name"),
      username: rowString(row, "username") || undefined,
      email: rowString(row, "email") || undefined,
      createdAt: rowString(row, "created_at"),
      passwordSalt: rowString(row, "password_salt") || undefined,
      passwordHash: rowString(row, "password_hash") || undefined,
      hasPassword: Boolean(rowString(row, "password_hash")),
    }));
}

export async function writeUsers(users: StoredUser[]) {
  const database = openDb();
  database.exec("BEGIN");
  try {
    database.prepare("DELETE FROM users").run();
    users.forEach((user) => writeUserRow(database, user));
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export async function createUser(name: string, password: string): Promise<StoredUser> {
  const database = openDb();
  const user: StoredUser = {
    id: `user-${Date.now()}`,
    name,
    createdAt: new Date().toISOString(),
    ...hashPassword(password),
  };
  database.exec("BEGIN");
  try {
    writeUserRow(database, user);
    writeAppStateRows(database, user.id, defaultAppState());
    database.exec("COMMIT");
    return user;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export async function updateUser(user: StoredUser) {
  writeUserRow(openDb(), user);
}

export async function createSession(userId: string) {
  const token = randomBytes(32).toString("hex");
  writeSessionRow(openDb(), { token, userId, createdAt: new Date().toISOString() });
  return token;
}

export async function findUserBySession(token: string): Promise<StoredUser | undefined> {
  const database = openDb();
  const row = database
    .prepare(
      `SELECT users.id, users.name, users.username, users.email, users.created_at, users.password_salt, users.password_hash
       FROM sessions
       JOIN users ON users.id = sessions.user_id
       WHERE sessions.token = ?`,
    )
    .get(token);
  if (!row) return undefined;
  return {
    id: rowString(row, "id"),
    name: rowString(row, "name"),
    username: rowString(row, "username") || undefined,
    email: rowString(row, "email") || undefined,
    createdAt: rowString(row, "created_at"),
    passwordSalt: rowString(row, "password_salt") || undefined,
    passwordHash: rowString(row, "password_hash") || undefined,
    hasPassword: Boolean(rowString(row, "password_hash")),
  };
}

export async function readAppState(userId: string): Promise<AppSnapshot> {
  const database = openDb();
  const savedSections = readSections(database, userId);
  const savedPlacements = readPlacements(database, userId);
  const savedSectionIds = new Set(savedSections.map((section) => section.id));
  const sourceConnections = mergeSourceConnectionSecrets(
    normalizeStoredSourceConnections(readSourceConnectionsFromDb(database, userId)),
    defaultSourceConnections,
  );

  return {
    tasks: readTasks(database, userId),
    sections:
      savedSections.length > 0
        ? [...savedSections, ...defaultSections.filter((section) => !savedSectionIds.has(section.id))].sort((a, b) => a.sort - b.sort)
        : defaultSections,
    placements: savedPlacements.length > 0 ? savedPlacements : defaultPlacements,
    sourceConnections,
    diaryItems: readDiaryItemsFromDb(database, userId),
    preferences: readPreferences(database, userId),
  };
}

export async function writeAppState(userId: string, state: AppSnapshot) {
  const database = openDb();
  const currentState = await readAppState(userId);
  const normalizedState = {
    ...state,
    preferences: state.preferences ?? currentState.preferences,
    sourceConnections: normalizeStoredSourceConnections(
      mergeSourceConnectionSecrets(state.sourceConnections ?? [], currentState.sourceConnections),
    ),
  };
  database.exec("BEGIN");
  try {
    writeAppStateRows(database, userId, normalizedState);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export async function readSourceConnections(userId?: string): Promise<SourceConnection[]> {
  if (!userId) return defaultSourceConnections;
  return (await readAppState(userId)).sourceConnections;
}

export async function writeSourceConnections(connections: SourceConnection[], userId?: string) {
  if (!userId) return;
  const database = openDb();
  const state = await readAppState(userId);
  const normalized = normalizeStoredSourceConnections(preserveSourceConnectionSecrets(connections, state.sourceConnections));
  database.exec("BEGIN");
  try {
    database.prepare("DELETE FROM source_connection_settings WHERE user_id = ?").run(userId);
    database.prepare("DELETE FROM source_connections WHERE user_id = ?").run(userId);
    writeSourceConnectionRows(database, userId, normalized);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function withPassword(user: StoredUser, password: string): StoredUser {
  return { ...user, ...hashPassword(password) };
}

export function sqlitePath() {
  return dbPath;
}
