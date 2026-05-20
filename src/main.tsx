import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Archive,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Circle,
  CircleDashed,
  Database,
  Download,
  ExternalLink,
  Filter,
  Flag,
  FolderKanban,
  GripVertical,
  Inbox,
  Layers3,
  Link2,
  Menu,
  MoreHorizontal,
  PanelRightClose,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Trash2,
  ToggleLeft,
  ToggleRight,
  Upload,
  X,
} from "lucide-react";
import { defaultPlacements, defaultSections, defaultSourceConnections, defaultUserPreferences } from "./data/seed";
import { taskPlugins } from "./plugins";
import {
  createUser,
  exportBackup,
  clearSessionToken,
  getSessionToken,
  loadCurrentSession,
  loadLocalSnapshot,
  loadUsers,
  loginUser,
  restoreBackup,
  savePlacements,
  saveDiaryItems,
  saveSections,
  saveSourceConnections,
  saveSourceTasks,
  updateAccount,
  loadDiaryItems,
  savePreferences,
} from "./storage/taskRepository";
import type {
  DiaryItem,
  DiaryNoteState,
  AppSnapshot,
  Priority,
  Section,
  SectionId,
  SourceConnection,
  SourceId,
  TaskPlacement,
  TaskState,
  TodoTask,
  User,
  UserPreferences,
} from "./types";
import "./styles.css";

function sourceMeta(sourceId: SourceId) {
  if (sourceId === "local") {
    return {
      id: "local" as const,
      name: "Local",
      color: "#0f766e",
      supportsMultipleAccounts: false,
      sync: async () => [],
    };
  }
  return taskPlugins.find((plugin) => plugin.id === sourceId)!;
}

function sourceIcon(sourceId: SourceId) {
  if (sourceId === "jira") return <FolderKanban size={15} />;
  if (sourceId === "local") return <Inbox size={15} />;
  if (sourceId === "mock") return <Database size={15} />;
  return <Layers3 size={15} />;
}

function priorityIcon(priority: Priority) {
  if (priority === "High") return <Flag className="priority high" size={15} />;
  if (priority === "Medium") return <Flag className="priority medium" size={15} />;
  if (priority === "Low") return <Flag className="priority low" size={15} />;
  return <CircleDashed className="priority none" size={15} />;
}

function pluginsWithMockLast() {
  return [...taskPlugins].sort((a, b) => {
    if (a.id === "mock") return 1;
    if (b.id === "mock") return -1;
    return 0;
  });
}

function normalizeSectionOrder(sections: Section[]) {
  return sections.map((section, index) => ({ ...section, sort: index }));
}

function initialsForName(name: string | undefined) {
  const parts = name?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (parts.length === 0) return "U";
  return parts.slice(0, 2).map((part) => part[0]?.toUpperCase()).join("");
}

function normalizeTaskState(task: TodoTask): TodoTask {
  const state = task.state ?? (task.completed ? "Done" : "Todo");
  return { ...task, state, completed: state === "Done" };
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function formatDiaryDay(dateKey: string) {
  return new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(new Date(`${dateKey}T12:00:00`));
}

function formatDiaryWeek(dateKey: string) {
  const date = new Date(`${dateKey}T12:00:00`);
  const temp = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  temp.setUTCDate(temp.getUTCDate() + 4 - (temp.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((temp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `Week ${week} - ${temp.getUTCFullYear()}`;
}

function addDays(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T12:00:00`);
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekdayDate(dateKey: string, weekday: number, direction: "last" | "next") {
  const date = new Date(`${dateKey}T12:00:00`);
  const current = (date.getDay() + 6) % 7;
  let diff = weekday - current;
  if (direction === "last" && diff >= 0) diff -= 7;
  if (direction === "next" && diff <= 0) diff += 7;
  date.setDate(date.getDate() + diff);
  return date.toISOString().slice(0, 10);
}

function App() {
  const [sections, setSections] = useState<Section[]>(defaultSections);
  const [placements, setPlacements] = useState<TaskPlacement[]>(defaultPlacements);
  const [tasks, setTasks] = useState<TodoTask[]>([]);
  const [sourceConnections, setSourceConnections] = useState<SourceConnection[]>(defaultSourceConnections);
  const [diaryItems, setDiaryItems] = useState<DiaryItem[]>([]);
  const [preferences, setPreferences] = useState<UserPreferences>(defaultUserPreferences);
  const [newDiaryNote, setNewDiaryNote] = useState("");
  const [editingDiaryItemId, setEditingDiaryItemId] = useState<string | null>(null);
  const [editingDiaryText, setEditingDiaryText] = useState("");
  const [draggedDiaryItemId, setDraggedDiaryItemId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(new Set());
  const [lastSelectedTaskId, setLastSelectedTaskId] = useState("");
  const [activeSources, setActiveSources] = useState<SourceId[]>(["todoist", "jira"]);
  const [search, setSearch] = useState("");
  const [draggedTaskIds, setDraggedTaskIds] = useState<string[]>([]);
  const [draggedSectionId, setDraggedSectionId] = useState<SectionId | null>(null);
  const [syncState, setSyncState] = useState("Synced 1m ago");
  const [activeView, setActiveView] = useState<"tasks" | "sources" | "diary">("diary");
  const [isDetailOpen, setIsDetailOpen] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [users, setUsers] = useState<User[]>([]);
  const [sessionToken, setSessionTokenState] = useState(getSessionToken());
  const [activeUser, setActiveUser] = useState<User | undefined>();
  const [activeSectionId, setActiveSectionId] = useState<SectionId>("today");
  const [collapsedSectionIds, setCollapsedSectionIds] = useState<Set<SectionId>>(new Set());
  const [isAddingSection, setIsAddingSection] = useState(false);
  const [newSectionName, setNewSectionName] = useState("");
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isAccountOpen, setIsAccountOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    loadUsers()
      .then(setUsers)
      .catch(() => setSyncState("User load failed"));
  }, []);

  useEffect(() => {
    if (!sessionToken) {
      setActiveUser(undefined);
      setHasLoaded(false);
      return;
    }

    async function load() {
      setHasLoaded(false);
      const sessionUser = await loadCurrentSession();
      if (!sessionUser) {
        setSessionTokenState("");
        setSyncState("Session expired");
        return;
      }
      setActiveUser(sessionUser);
      const snapshot = await loadLocalSnapshot();
      setTasks(snapshot.tasks.map(normalizeTaskState));
      setSections(snapshot.sections);
      setPlacements(snapshot.placements);
      setSourceConnections(snapshot.sourceConnections);
      setPreferences(snapshot.preferences ?? defaultUserPreferences);
      const serverDiary = await loadDiaryItems().catch(() => snapshot.diaryItems ?? []);
      setDiaryItems(serverDiary);
      setActiveSources([...new Set(snapshot.sourceConnections.filter((connection) => connection.enabled).map((connection) => connection.sourceId))]);
      setHasLoaded(true);
    }

    load().catch(() => setSyncState("Local DB unavailable"));
  }, [sessionToken]);

  useEffect(() => {
    if (!hasLoaded) return;
    saveSections(sections).catch(() => setSyncState("Local DB unavailable"));
  }, [hasLoaded, sections]);

  useEffect(() => {
    if (!hasLoaded) return;
    savePlacements(placements).catch(() => setSyncState("Local DB unavailable"));
  }, [hasLoaded, placements]);

  useEffect(() => {
    if (!hasLoaded) return;
    saveSourceConnections(sourceConnections).catch(() => setSyncState("Local server save failed"));
  }, [hasLoaded, sourceConnections]);

  const enabledConnectionIds = useMemo(
    () => new Set(sourceConnections.filter((connection) => connection.enabled).map((connection) => connection.id)),
    [sourceConnections],
  );

  const visibleTasks = useMemo(() => {
    return tasks.filter((task) => {
      const matchesSource = activeSources.includes(task.sourceId);
      const matchesConnection = task.sourceId === "local" || enabledConnectionIds.has(task.connectionId);
      const matchesSearch = task.title.toLowerCase().includes(search.toLowerCase());
      return matchesSource && matchesConnection && matchesSearch;
    });
  }, [activeSources, enabledConnectionIds, search, tasks]);

  const selectedTask = visibleTasks.find((task) => task.id === selectedTaskId) ?? visibleTasks[0];
  const placementMap = new Map(placements.map((placement) => [placement.taskId, placement]));

  const sectionTaskMap = sections.reduce<Record<SectionId, TodoTask[]>>((acc, section) => {
    acc[section.id] = visibleTasks
      .filter((task) => placementMap.get(task.id)?.sectionId === section.id)
      .sort((a, b) => (placementMap.get(a.id)?.sort ?? 0) - (placementMap.get(b.id)?.sort ?? 0));
    return acc;
  }, {});
  const visibleSectionCounts = Object.fromEntries(
    sections.map((section) => [section.id, sectionTaskMap[section.id]?.length ?? 0]),
  ) as Record<SectionId, number>;
  const orderedVisibleTaskIds = sections.flatMap((section) => (sectionTaskMap[section.id] ?? []).map((task) => task.id));

  function addSection(name: string) {
    if (!name?.trim()) return;
    const baseId = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || "section";
    const existingIds = new Set(sections.map((section) => section.id));
    let id = baseId;
    let suffix = 2;
    while (existingIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    const section: Section = {
      id,
      name: name.trim(),
      sort: sections.length,
    };
    setSections((current) => normalizeSectionOrder([...current, section]));
    setActiveSectionId(section.id);
    setNewSectionName("");
    setIsAddingSection(false);
    window.requestAnimationFrame(() => {
      sectionRefs.current[section.id]?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function deleteSection(sectionId: SectionId) {
    if (sections.length <= 1) return;
    const fallback = sections.find((section) => section.id !== sectionId)!;
    setSections((current) => normalizeSectionOrder(current.filter((section) => section.id !== sectionId)));
    setPlacements((current) =>
      current.map((placement) =>
        placement.sectionId === sectionId ? { ...placement, sectionId: fallback.id, sort: 999 } : placement,
      ),
    );
    if (activeSectionId === sectionId) setActiveSectionId(fallback.id);
  }

  function toggleSource(sourceId: SourceId) {
    setActiveSources((current) =>
      current.includes(sourceId) ? current.filter((id) => id !== sourceId) : [...current, sourceId],
    );
  }

  function placeNewTasks(syncedTasks: TodoTask[]) {
    setPlacements((current) => {
      const placedTaskIds = new Set(current.map((placement) => placement.taskId));
      const targetSectionId = sections.some((section) => section.id === "triage") ? "triage" : sections[0]?.id;
      if (!targetSectionId) return current;

      const maxSort = current
        .filter((placement) => placement.sectionId === targetSectionId)
        .reduce((max, placement) => Math.max(max, placement.sort), -1);
      const newPlacements = syncedTasks
        .filter((task) => !placedTaskIds.has(task.id))
        .map((task, index) => ({
          taskId: task.id,
          sectionId: targetSectionId,
          sort: maxSort + index + 1,
        }));

      return newPlacements.length > 0 ? [...current, ...newPlacements] : current;
    });
  }

  async function syncPlugins() {
    setSyncState("Syncing...");
    const enabledConnections = sourceConnections.filter((connection) => connection.enabled);
    const results = await Promise.all(
      enabledConnections.map(async (connection) => {
        try {
          return {
            connectionId: connection.id,
            ok: true as const,
            tasks: await sourceMeta(connection.sourceId).sync(connection),
          };
        } catch (error) {
          return {
            connectionId: connection.id,
            ok: false as const,
            error: error instanceof Error ? error.message : "Sync failed",
            tasks: [],
          };
        }
      }),
    );
    const currentTaskState = new Map(tasks.map((task) => [task.id, normalizeTaskState(task).state]));
    const synced = results.flatMap((result) =>
      result.tasks.map((task) => {
        const normalized = normalizeTaskState(task);
        const currentState = currentTaskState.get(normalized.id);
        if (normalized.sourceId === "todoist" && normalized.state !== "Done" && currentState === "In Progress") {
          return { ...normalized, state: "In Progress" as TaskState, completed: false };
        }
        return normalized;
      }),
    );
    const failedResults = new Map(results.filter((result) => !result.ok).map((result) => [result.connectionId, result.error]));
    const syncedCounts = new Map(results.filter((result) => result.ok).map((result) => [result.connectionId, result.tasks.length]));
    await saveSourceTasks(synced);
    placeNewTasks(synced);
    setTasks((current) => [
      ...current.filter((task) => !enabledConnections.some((connection) => connection.id === task.connectionId)),
      ...synced,
    ]);
    setSourceConnections((current) =>
      current.map((connection) =>
        connection.enabled
          ? {
              ...connection,
              status: failedResults.has(connection.id) ? "error" : "connected",
              lastSync: failedResults.has(connection.id) ? "Sync failed" : `Just now · ${syncedCounts.get(connection.id) ?? 0} tasks`,
              settings: {
                ...connection.settings,
                syncError: failedResults.get(connection.id) ?? "",
              },
            }
          : connection,
      ),
    );
    setSyncState(failedResults.size > 0 ? "Sync errors" : "Synced now");
  }

  function updateSourceConnection(connectionId: string, patch: Partial<SourceConnection>) {
    setSourceConnections((current) =>
      current.map((connection) => (connection.id === connectionId ? { ...connection, ...patch } : connection)),
    );
  }

  function updateSourceSetting(connectionId: string, key: string, value: string) {
    setSourceConnections((current) =>
      current.map((connection) =>
        connection.id === connectionId ? { ...connection, settings: { ...connection.settings, [key]: value } } : connection,
      ),
    );
  }

  function toggleConnectionEnabled(connectionId: string) {
    setSourceConnections((current) =>
      current.map((connection) => {
        if (connection.id !== connectionId) return connection;
        const enabled = !connection.enabled;
        return {
          ...connection,
          enabled,
          status: enabled ? "connected" : "disconnected",
          lastSync: enabled ? connection.lastSync : "Disabled",
        };
      }),
    );
  }

  function addConnection(sourceId: SourceId) {
    const number = sourceConnections.filter((connection) => connection.sourceId === sourceId).length + 1;
    const plugin = sourceMeta(sourceId);
    const id = `${sourceId}-${Date.now()}`;
    const settings: Record<string, string> =
      sourceId === "jira"
        ? {
            siteUrl: "",
            email: "",
            apiToken: "",
            jql: "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC",
            todoStateName: "To Do",
            inProgressStateName: "In Progress",
            doneStateName: "Done",
          }
        : sourceId === "todoist"
          ? { token: "" }
          : {};

    setSourceConnections((current) => [
      ...current,
      {
        id,
        sourceId,
        displayName: `${plugin.name} ${number}`,
        enabled: false,
        status: "disconnected",
        lastSync: "Never",
        settings,
      },
    ]);
  }

  async function handleCreateUser(name: string, password: string) {
    const user = await createUser(name, password);
    setUsers((current) => [...current, user]);
    setActiveUser(user);
    setSessionTokenState(getSessionToken());
  }

  async function handleLogin(userId: string, password: string) {
    const user = await loginUser(userId, password);
    setUsers((current) => current.map((item) => (item.id === user.id ? user : item)));
    setActiveUser(user);
    setSessionTokenState(getSessionToken());
  }

  function deleteConnection(connectionId: string) {
    const connection = sourceConnections.find((item) => item.id === connectionId);
    if (!connection || !sourceMeta(connection.sourceId).supportsMultipleAccounts) return;

    setSourceConnections((current) => current.filter((item) => item.id !== connectionId));
    const remainingTaskIds = new Set(tasks.filter((task) => task.connectionId !== connectionId).map((task) => task.id));
    const nextTasks = tasks.filter((task) => task.connectionId !== connectionId);
    setTasks(nextTasks);
    saveSourceTasks(nextTasks).catch(() => setSyncState("Local DB unavailable"));
    setPlacements((current) => current.filter((placement) => remainingTaskIds.has(placement.taskId)));
    const removedTaskIds = new Set(tasks.filter((task) => task.connectionId === connectionId).map((task) => task.id));
    setSelectedTaskIds((current) => new Set([...current].filter((taskId) => !removedTaskIds.has(taskId))));
    if (tasks.some((task) => task.id === selectedTaskId && task.connectionId === connectionId)) {
      setSelectedTaskId("");
    }
  }

  function moveTasks(taskIds: string[], sectionId: SectionId, targetIndex: number) {
    const movingIds = [...new Set(taskIds)];
    if (movingIds.length === 0) return;
    const tasksInSection = placements
      .filter((placement) => placement.sectionId === sectionId && !movingIds.includes(placement.taskId))
      .sort((a, b) => a.sort - b.sort);
    tasksInSection.splice(
      targetIndex,
      0,
      ...movingIds.map((taskId, index) => ({ taskId, sectionId, sort: targetIndex + index })),
    );

    const next = placements
      .filter((placement) => placement.sectionId !== sectionId && !movingIds.includes(placement.taskId))
      .concat(tasksInSection.map((placement, index) => ({ ...placement, sort: index })));

    setPlacements(next);
  }

  function handleTaskSelect(taskId: string, event: React.MouseEvent) {
    const isToggle = event.metaKey || event.ctrlKey;
    const isRange = event.shiftKey && lastSelectedTaskId;

    setSelectedTaskId(taskId);
    setIsDetailOpen(true);
    setSelectedTaskIds((current) => {
      if (isRange) {
        const start = orderedVisibleTaskIds.indexOf(lastSelectedTaskId);
        const end = orderedVisibleTaskIds.indexOf(taskId);
        if (start !== -1 && end !== -1) {
          const [from, to] = start < end ? [start, end] : [end, start];
          return new Set([...current, ...orderedVisibleTaskIds.slice(from, to + 1)]);
        }
      }

      if (isToggle) {
        const next = new Set(current);
        if (next.has(taskId)) {
          next.delete(taskId);
        } else {
          next.add(taskId);
        }
        return next;
      }

      return new Set([taskId]);
    });
    setLastSelectedTaskId(taskId);
  }

  function startTaskDrag(taskId: string) {
    if (selectedTaskIds.has(taskId)) {
      setDraggedTaskIds([...selectedTaskIds]);
      return;
    }
    setSelectedTaskId(taskId);
    setSelectedTaskIds(new Set([taskId]));
    setLastSelectedTaskId(taskId);
    setDraggedTaskIds([taskId]);
  }

  async function persistDiaryItems(nextItems: DiaryItem[]) {
    setDiaryItems(nextItems);
    try {
      await saveDiaryItems(nextItems);
    } catch {
      setSyncState("Diary save failed");
    }
  }

  function persistPreferences(nextPreferences: UserPreferences) {
    setPreferences(nextPreferences);
    savePreferences(nextPreferences).catch(() => setSyncState("Preference save failed"));
  }

  function logout() {
    clearSessionToken();
    setSessionTokenState("");
    setActiveUser(undefined);
    setHasLoaded(false);
  }

  function applySnapshot(snapshot: AppSnapshot) {
    setTasks(snapshot.tasks.map(normalizeTaskState));
    setSections(snapshot.sections);
    setPlacements(snapshot.placements);
    setSourceConnections(snapshot.sourceConnections);
    setDiaryItems(snapshot.diaryItems ?? []);
    setPreferences(snapshot.preferences ?? defaultUserPreferences);
    setActiveSources([...new Set(snapshot.sourceConnections.filter((connection) => connection.enabled).map((connection) => connection.sourceId))]);
  }

  async function handleAccountSave(payload: Parameters<typeof updateAccount>[0]) {
    const user = await updateAccount(payload);
    setActiveUser(user);
    setUsers((current) => current.map((item) => (item.id === user.id ? user : item)));
    setSyncState("Account updated");
  }

  async function handleBackupExport() {
    const backup = await exportBackup();
    const blob = new Blob([`${JSON.stringify(backup, null, 2)}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `unifyd-backup-${todayKey()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleBackupRestore(file: File) {
    const backup = JSON.parse(await file.text());
    const snapshot = await restoreBackup(backup);
    applySnapshot(snapshot);
    setSyncState("Backup restored");
  }

  function insertDiaryItem(items: DiaryItem[], item: DiaryItem) {
    const dayItems = items.filter((diaryItem) => diaryItem.date === item.date);
    const minSort = dayItems.reduce((min, diaryItem) => Math.min(min, diaryItem.sort), 0);
    const maxSort = dayItems.reduce((max, diaryItem) => Math.max(max, diaryItem.sort), -1);
    const shouldUseLowestSort =
      (preferences.diaryEntryOrder === "newest-first" && preferences.diaryNewItemPosition === "first") ||
      (preferences.diaryEntryOrder === "oldest-first" && preferences.diaryNewItemPosition === "last");

    return [...items, { ...item, sort: shouldUseLowestSort ? minSort - 1 : maxSort + 1 }];
  }

  function addDiaryTask(task: TodoTask) {
    const date = todayKey();
    const item: DiaryItem = {
      id: `diary-${Date.now()}`,
      type: "task",
      date,
      sort: 0,
      createdAt: new Date().toISOString(),
      text: "Worked on",
      taskId: task.id,
      taskTitle: task.title,
      sourceId: task.sourceId,
      connectionId: task.connectionId,
      taskUrl: task.url,
    };
    persistDiaryItems(insertDiaryItem(diaryItems, item));
    setSyncState("Added to diary");
  }

  function addDiaryNote() {
    if (!newDiaryNote.trim()) return;
    const date = todayKey();
    const item: DiaryItem = {
      id: `diary-${Date.now()}`,
      type: "note",
      date,
      sort: 0,
      createdAt: new Date().toISOString(),
      text: newDiaryNote.trim(),
    };
    setNewDiaryNote("");
    persistDiaryItems(insertDiaryItem(diaryItems, item));
  }

  function startEditDiaryItem(item: DiaryItem) {
    setEditingDiaryItemId(item.id);
    setEditingDiaryText(item.text);
  }

  function saveEditedDiaryItem() {
    if (!editingDiaryItemId) return;
    const text = editingDiaryText.trim();
    if (!text) return;
    persistDiaryItems(diaryItems.map((item) => (item.id === editingDiaryItemId ? { ...item, text } : item)));
    setEditingDiaryItemId(null);
    setEditingDiaryText("");
  }

  function deleteDiaryItem(itemId: string) {
    persistDiaryItems(diaryItems.filter((item) => item.id !== itemId));
    if (editingDiaryItemId === itemId) {
      setEditingDiaryItemId(null);
      setEditingDiaryText("");
    }
  }

  function setDiaryNoteState(itemId: string, noteState: DiaryNoteState) {
    persistDiaryItems(
      diaryItems.map((item) =>
        item.id === itemId && item.type === "note" ? { ...item, noteState, completed: noteState === "checked" } : item,
      ),
    );
  }

  function moveDiaryItemToDate(itemId: string, date: string) {
    const item = diaryItems.find((diaryItem) => diaryItem.id === itemId);
    if (!item || !date) return;
    const remainingItems = diaryItems.filter((diaryItem) => diaryItem.id !== itemId);
    const nextItems = insertDiaryItem(remainingItems, { ...item, date });
    persistDiaryItems(nextItems);
  }

  async function completeDiaryTask(item: DiaryItem) {
    if (!item.taskId) return;
    await updateTaskState(item.taskId, "Done");
    persistDiaryItems(diaryItems.map((diaryItem) => (diaryItem.id === item.id ? { ...diaryItem, text: "Completed" } : diaryItem)));
  }

  function reorderDiaryItem(sourceItemId: string, targetItemId: string, targetDate?: string) {
    if (sourceItemId === targetItemId) return;
    const source = diaryItems.find((item) => item.id === sourceItemId);
    if (!source) return;
    const target = diaryItems.find((item) => item.id === targetItemId);
    const destinationDate = targetDate ?? target?.date;
    if (!destinationDate) return;
    const destinationItems = diaryItems
      .filter((item) => item.date === destinationDate && item.id !== sourceItemId)
      .sort((a, b) => a.sort - b.sort);
    const targetIndex = target ? destinationItems.findIndex((item) => item.id === target.id) : destinationItems.length;
    const insertionIndex =
      preferences.diaryEntryOrder === "oldest-first" && target
        ? (targetIndex === -1 ? destinationItems.length : targetIndex) + 1
        : targetIndex === -1
          ? destinationItems.length
          : targetIndex;
    destinationItems.splice(insertionIndex, 0, { ...source, date: destinationDate });
    const reordered = new Map(destinationItems.map((item, index) => [item.id, { ...item, sort: index }]));
    persistDiaryItems(
      diaryItems.map((item) => {
        if (item.id === sourceItemId) return reordered.get(sourceItemId)!;
        return reordered.get(item.id) ?? item;
      }),
    );
  }

  function scrollToSection(sectionId: SectionId) {
    setActiveView("tasks");
    setIsSidebarOpen(false);
    setActiveSectionId(sectionId);
    window.requestAnimationFrame(() => {
      sectionRefs.current[sectionId]?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function selectDiaryTask(taskId: string) {
    setSelectedTaskId(taskId);
    setSelectedTaskIds(new Set([taskId]));
    setIsDetailOpen(true);
  }

  function toggleSectionCollapsed(sectionId: SectionId) {
    setCollapsedSectionIds((current) => {
      const next = new Set(current);
      if (next.has(sectionId)) {
        next.delete(sectionId);
      } else {
        next.add(sectionId);
      }
      return next;
    });
  }

  function reorderSection(sourceSectionId: SectionId, targetSectionId: SectionId) {
    if (sourceSectionId === targetSectionId) return;
    setSections((current) => {
      const ordered = [...current].sort((a, b) => a.sort - b.sort);
      const sourceIndex = ordered.findIndex((section) => section.id === sourceSectionId);
      const targetIndex = ordered.findIndex((section) => section.id === targetSectionId);
      if (sourceIndex === -1 || targetIndex === -1) return current;
      const [moved] = ordered.splice(sourceIndex, 1);
      ordered.splice(targetIndex, 0, moved);
      return normalizeSectionOrder(ordered);
    });
    setActiveSectionId(sourceSectionId);
  }

  async function updateTaskStates(taskIds: string[], state: TaskState) {
    const targetIds = [...new Set(taskIds)];
    const targetTasks = targetIds
      .map((taskId) => tasks.find((item) => item.id === taskId))
      .filter((task): task is TodoTask => Boolean(task));
    if (targetTasks.length === 0) return;
    setSyncState(targetTasks.length === 1 ? "Updating task..." : `Updating ${targetTasks.length} tasks...`);
    try {
      for (const task of targetTasks) {
        const connection = sourceConnections.find((item) => item.id === task.connectionId);
        if (!connection) continue;
        await sourceMeta(task.sourceId).setTaskState?.(connection, task, state);
      }
      const targetSet = new Set(targetTasks.map((task) => task.id));
      const nextTasks = tasks.map((item) =>
        targetSet.has(item.id) ? { ...item, state, completed: state === "Done" } : item,
      );
      setTasks(nextTasks);
      await saveSourceTasks(nextTasks);
      if (state === "Done") {
        const today = todayKey();
        persistDiaryItems(
          diaryItems.map((item) =>
            item.type === "task" && item.date === today && item.taskId && targetSet.has(item.taskId)
              ? { ...item, text: "Completed" }
              : item,
          ),
        );
      }
      setSyncState(targetTasks.length === 1 ? "Task updated" : `${targetTasks.length} tasks updated`);
    } catch (error) {
      setSyncState(error instanceof Error ? error.message : "Task update failed");
    }
  }

  function updateTaskState(taskId: string, state: TaskState) {
    return updateTaskStates([taskId], state);
  }

  async function deleteTasks(taskIds: string[]) {
    const targetIds = [...new Set(taskIds)];
    const targetTasks = targetIds
      .map((taskId) => tasks.find((item) => item.id === taskId))
      .filter((task): task is TodoTask => Boolean(task));
    if (targetTasks.length === 0) return;
    setSyncState(targetTasks.length === 1 ? "Deleting task..." : `Deleting ${targetTasks.length} tasks...`);
    try {
      for (const task of targetTasks) {
        const connection = sourceConnections.find((item) => item.id === task.connectionId);
        if (!connection) continue;
        await sourceMeta(task.sourceId).deleteTask?.(connection, task);
      }
      const targetSet = new Set(targetTasks.map((task) => task.id));
      const nextTasks = tasks.filter((item) => !targetSet.has(item.id));
      const nextPlacements = placements.filter((placement) => !targetSet.has(placement.taskId));
      setTasks(nextTasks);
      setPlacements(nextPlacements);
      setSelectedTaskIds((current) => new Set([...current].filter((taskId) => !targetSet.has(taskId))));
      await saveSourceTasks(nextTasks);
      if (targetSet.has(selectedTaskId)) setSelectedTaskId(nextTasks[0]?.id ?? "");
      setSyncState(targetTasks.length === 1 ? "Task deleted" : `${targetTasks.length} tasks deleted`);
    } catch (error) {
      setSyncState(error instanceof Error ? error.message : "Task delete failed");
    }
  }

  function deleteTask(taskId: string) {
    return deleteTasks([taskId]);
  }

  async function addLocalTask(sectionId: SectionId, title: string) {
    if (!title.trim()) return;
    const id = `local-${Date.now()}`;
    const task: TodoTask = {
      id,
      externalId: id,
      sourceId: "local",
      connectionId: "local",
      title: title.trim(),
      priority: "None",
      due: "No date",
      project: "Local",
      labels: [],
      notes: "",
      url: "",
      state: "Todo",
      completed: false,
    };
    const maxSort = placements
      .filter((placement) => placement.sectionId === sectionId)
      .reduce((max, placement) => Math.max(max, placement.sort), -1);
    const nextTasks = [...tasks, task];
    const nextPlacements = [...placements, { taskId: id, sectionId, sort: maxSort + 1 }];
    setTasks(nextTasks);
    setPlacements(nextPlacements);
    if (!activeSources.includes("local")) setActiveSources((current) => [...current, "local"]);
    setSelectedTaskId(id);
    setSelectedTaskIds(new Set([id]));
    setIsDetailOpen(true);
    await saveSourceTasks(nextTasks);
  }

  if (!sessionToken || !activeUser) {
    return <AuthGate users={users} onCreateUser={handleCreateUser} onLogin={handleLogin} />;
  }

  return (
    <main className={[isDetailOpen && selectedTask && activeView !== "sources" ? "app-shell" : "app-shell detail-closed", isSidebarOpen ? "sidebar-open" : ""].join(" ")}>
      <button className="mobile-menu-button" aria-label="Open menu" onClick={() => setIsSidebarOpen(true)}>
        <Menu size={20} />
      </button>
      {isSidebarOpen ? <button className="sidebar-backdrop" aria-label="Close menu" onClick={() => setIsSidebarOpen(false)} /> : null}
      <Sidebar
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        sections={sections}
        tasks={tasks}
        visibleTasks={visibleTasks}
        sectionCounts={visibleSectionCounts}
        sourceConnections={sourceConnections}
        activeSources={activeSources}
        isAddingSection={isAddingSection}
        newSectionName={newSectionName}
        onAddSection={() => setIsAddingSection(true)}
        onCancelAddSection={() => {
          setIsAddingSection(false);
          setNewSectionName("");
        }}
        onChangeNewSectionName={setNewSectionName}
        onSubmitNewSection={() => addSection(newSectionName)}
        onSelectSource={toggleSource}
        onSync={syncPlugins}
        syncState={syncState}
        activeUser={activeUser}
        onOpenAccount={() => setIsAccountOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onLogout={logout}
        activeSectionId={activeSectionId}
        onOpenSources={() => {
          setActiveView("sources");
          setIsSidebarOpen(false);
        }}
        onOpenDiary={() => {
          setActiveView("diary");
          setIsSidebarOpen(false);
        }}
        onSelectSection={scrollToSection}
        draggedTaskId={draggedTaskIds[0] ?? null}
        draggedSectionId={draggedSectionId}
        onSectionDragStart={setDraggedSectionId}
        onSectionDragEnd={() => setDraggedSectionId(null)}
        onReorderSection={(targetSectionId) => {
          if (!draggedSectionId) return;
          reorderSection(draggedSectionId, targetSectionId);
          setDraggedSectionId(null);
        }}
        onDropTaskToSection={(sectionId) => {
          if (draggedTaskIds.length === 0) return;
          const targetIndex = placements.filter((placement) => placement.sectionId === sectionId).length;
          moveTasks(draggedTaskIds, sectionId, targetIndex);
          setDraggedTaskIds([]);
        }}
      />
      {activeView === "tasks" ? (
        <>
          <section className="workspace">
            <header className="topbar">
              <div className="search-box">
                <Search size={17} />
                <input
                  aria-label="Search tasks"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search tasks..."
                />
                <kbd>⌘K</kbd>
              </div>
              <button className="ghost-button">
                <Filter size={16} />
                Filter
              </button>
              <button className="ghost-button">
                <Layers3 size={16} />
                Group: Section
                <ChevronDown size={15} />
              </button>
              <button className="ghost-button">
                <GripVertical size={16} />
                Sort: Manual
                <ChevronDown size={15} />
              </button>
            </header>
            {selectedTaskIds.size > 1 ? (
              <div className="batch-bar">
                <span>{selectedTaskIds.size} selected</span>
                <button onClick={() => updateTaskStates([...selectedTaskIds], "Todo")}>
                  <Circle size={16} />
                  Todo
                </button>
                <button onClick={() => updateTaskStates([...selectedTaskIds], "In Progress")}>
                  <CircleDashed size={16} />
                  In Progress
                </button>
                <button onClick={() => updateTaskStates([...selectedTaskIds], "Done")}>
                  <CheckCircle2 size={16} />
                  Done
                </button>
                <button className="danger-button" onClick={() => deleteTasks([...selectedTaskIds])}>
                  <Trash2 size={16} />
                  Delete
                </button>
              </div>
            ) : null}
            <div className="task-scroll">
              {sections.map((section) => (
                <TaskSection
                  key={section.id}
                  section={section}
                  sectionRef={(node) => {
                    sectionRefs.current[section.id] = node;
                  }}
                  tasks={sectionTaskMap[section.id]}
                  connections={sourceConnections}
                  selectedTaskIds={selectedTaskIds}
                  isCollapsed={collapsedSectionIds.has(section.id)}
                  draggedTaskIds={draggedTaskIds}
                  onDeleteSection={deleteSection}
                  onToggleCollapsed={toggleSectionCollapsed}
                  onSelect={handleTaskSelect}
                  onSetTaskState={updateTaskState}
                  onAddTask={(title) => addLocalTask(section.id, title)}
                  onDragStart={startTaskDrag}
                  onDropTask={(targetIndex) => {
                    if (draggedTaskIds.length > 0) moveTasks(draggedTaskIds, section.id, targetIndex);
                    setDraggedTaskIds([]);
                  }}
                />
              ))}
            </div>
          </section>
        </>
      ) : activeView === "diary" ? (
        <DiaryView
          items={diaryItems}
          preferences={preferences}
          newNote={newDiaryNote}
          onNewNoteChange={setNewDiaryNote}
          onAddNote={addDiaryNote}
          onPreferencesChange={persistPreferences}
          draggedItemId={draggedDiaryItemId}
          onDragStart={setDraggedDiaryItemId}
          onDragEnd={() => setDraggedDiaryItemId(null)}
          onReorder={(targetItemId) => {
            if (!draggedDiaryItemId) return;
            reorderDiaryItem(draggedDiaryItemId, targetItemId);
            setDraggedDiaryItemId(null);
          }}
          onDropToDate={(date) => {
            if (!draggedDiaryItemId) return;
            reorderDiaryItem(draggedDiaryItemId, "", date);
            setDraggedDiaryItemId(null);
          }}
          editingItemId={editingDiaryItemId}
          editingText={editingDiaryText}
          onStartEdit={startEditDiaryItem}
          onEditingTextChange={setEditingDiaryText}
          onSaveEdit={saveEditedDiaryItem}
          onCancelEdit={() => {
            setEditingDiaryItemId(null);
            setEditingDiaryText("");
          }}
          onDeleteItem={deleteDiaryItem}
          onSetNoteState={setDiaryNoteState}
          onSelectTask={selectDiaryTask}
          onMoveItem={moveDiaryItemToDate}
          onCompleteTask={completeDiaryTask}
        />
      ) : (
        <SourceManager
          connections={sourceConnections}
          tasks={tasks}
          onBack={() => setActiveView("tasks")}
          onToggle={toggleConnectionEnabled}
          onUpdate={updateSourceConnection}
          onUpdateSetting={updateSourceSetting}
          onAddConnection={addConnection}
          onDeleteConnection={deleteConnection}
        />
      )}
      {selectedTask && isDetailOpen && activeView !== "sources" ? (
        <DetailPanel
          task={selectedTask}
          section={sections.find((section) => section.id === placementMap.get(selectedTask.id)?.sectionId)}
          connection={sourceConnections.find((sourceConnection) => sourceConnection.id === selectedTask.connectionId)}
          onSetTaskState={updateTaskState}
          onDeleteTask={deleteTask}
          onClose={() => setIsDetailOpen(false)}
          onWorkOnTask={addDiaryTask}
        />
      ) : activeView === "tasks" && isDetailOpen ? <EmptyDetailPanel /> : null}
      {isAccountOpen && activeUser ? (
        <AccountDialog user={activeUser} onClose={() => setIsAccountOpen(false)} onSave={handleAccountSave} />
      ) : null}
      {isSettingsOpen ? (
        <SettingsDialog
          preferences={preferences}
          onPreferencesChange={persistPreferences}
          onOpenSources={() => {
            setActiveView("sources");
            setIsSettingsOpen(false);
          }}
          onExportBackup={handleBackupExport}
          onRestoreBackup={handleBackupRestore}
          onClose={() => setIsSettingsOpen(false)}
        />
      ) : null}
    </main>
  );
}

function AuthGate({
  users,
  onCreateUser,
  onLogin,
}: {
  users: User[];
  onCreateUser: (name: string, password: string) => Promise<void>;
  onLogin: (userId: string, password: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [selectedUserId, setSelectedUserId] = useState(users[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const hasUsers = users.length > 0;
  const selectedUser = users.find((user) => user.id === selectedUserId) ?? users[0];

  async function createFirstUser() {
    if (!name.trim() || !password) return;
    setBusy(true);
    setError("");
    await onCreateUser(name.trim(), password)
      .catch(() => setError("Could not create user"))
      .finally(() => setBusy(false));
  }

  async function login() {
    if (!selectedUser || !password) return;
    setBusy(true);
    setError("");
    await onLogin(selectedUser.id, password)
      .catch(() => setError("Password incorrect"))
      .finally(() => setBusy(false));
  }

  return (
    <main className="auth-shell">
      <section className="auth-panel">
        <div className="brand auth-brand">
          <div className="brand-mark">
            <Layers3 size={23} />
          </div>
          <strong>Unifyd</strong>
        </div>
        <h1>{hasUsers ? "Log in" : "Create first user"}</h1>
        <p>
          {hasUsers
            ? "Enter password to load server-side sections, placements, tasks, and source settings."
            : "No user exists yet. Create one with password; current local triage state migrates into this user on first load."}
        </p>

        {hasUsers ? (
          <div className="auth-form">
            <div className="user-list">
              {users.map((user) => (
                <button
                  key={user.id}
                  className={user.id === selectedUser?.id ? "selected" : ""}
                  onClick={() => setSelectedUserId(user.id)}
                >
                  <Circle size={16} />
                  {user.name}
                  <span>{user.hasPassword ? new Date(user.createdAt).toLocaleDateString() : "Set password"}</span>
                </button>
              ))}
            </div>
            <label>
              Password
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={selectedUser?.hasPassword ? "Password" : "Set password"}
              />
            </label>
            {error ? <p className="auth-error">{error}</p> : null}
            <button className="primary-button" onClick={login} disabled={busy || !selectedUser || !password}>
              <ShieldCheck size={17} />
              {selectedUser?.hasPassword ? "Log in" : "Set password"}
            </button>
          </div>
        ) : (
          <div className="auth-form">
            <label>
              Name
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Your name" />
            </label>
            <label>
              Password
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Password"
              />
            </label>
            {error ? <p className="auth-error">{error}</p> : null}
            <button className="primary-button" onClick={createFirstUser} disabled={busy || !name.trim() || !password}>
              <Plus size={17} />
              Create user
            </button>
          </div>
        )}
      </section>
    </main>
  );
}

function Sidebar({
  isOpen,
  onClose,
  sections,
  tasks,
  visibleTasks,
  sectionCounts,
  sourceConnections,
  activeSources,
  isAddingSection,
  newSectionName,
  onAddSection,
  onCancelAddSection,
  onChangeNewSectionName,
  onSubmitNewSection,
  onSelectSource,
  onSync,
  syncState,
  activeUser,
  onOpenAccount,
  onOpenSettings,
  onLogout,
  activeSectionId,
  onOpenSources,
  onOpenDiary,
  onSelectSection,
  draggedTaskId,
  draggedSectionId,
  onSectionDragStart,
  onSectionDragEnd,
  onReorderSection,
  onDropTaskToSection,
}: {
  isOpen: boolean;
  onClose: () => void;
  sections: Section[];
  tasks: TodoTask[];
  visibleTasks: TodoTask[];
  sectionCounts: Record<SectionId, number>;
  sourceConnections: SourceConnection[];
  activeSources: SourceId[];
  isAddingSection: boolean;
  newSectionName: string;
  onAddSection: () => void;
  onCancelAddSection: () => void;
  onChangeNewSectionName: (name: string) => void;
  onSubmitNewSection: () => void;
  onSelectSource: (sourceId: SourceId) => void;
  onSync: () => void;
  syncState: string;
  activeUser?: User;
  onOpenAccount: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  activeSectionId: SectionId;
  onOpenSources: () => void;
  onOpenDiary: () => void;
  onSelectSection: (sectionId: SectionId) => void;
  draggedTaskId: string | null;
  draggedSectionId: SectionId | null;
  onSectionDragStart: (sectionId: SectionId) => void;
  onSectionDragEnd: () => void;
  onReorderSection: (targetSectionId: SectionId) => void;
  onDropTaskToSection: (sectionId: SectionId) => void;
}) {
  const enabledSourceIds = new Set(sourceConnections.filter((connection) => connection.enabled).map((connection) => connection.sourceId));
  const enabledPlugins = pluginsWithMockLast().filter((plugin) => enabledSourceIds.has(plugin.id));

  return (
    <aside className={isOpen ? "sidebar open" : "sidebar"}>
      <button className="sidebar-close" aria-label="Close menu" onClick={onClose}>
        <X size={18} />
      </button>
      <div className="brand">
        <div className="brand-mark">
          <Layers3 size={23} />
        </div>
        <strong>Unifyd</strong>
      </div>
      <nav className="side-nav">
        <button className="nav-item active" onClick={onOpenDiary}>
          <BookOpen size={17} />
          Diary
        </button>
      </nav>

      <div className="side-heading">
        <span>Sections</span>
        <button onClick={onAddSection}>
          <Plus size={14} />
          Add section
        </button>
      </div>
      <nav className="side-nav compact">
        {isAddingSection ? (
          <form
            className="section-add-form"
            onSubmit={(event) => {
              event.preventDefault();
              onSubmitNewSection();
            }}
          >
            <input
              autoFocus
              value={newSectionName}
              onChange={(event) => onChangeNewSectionName(event.target.value)}
              placeholder="Section name"
              onKeyDown={(event) => {
                if (event.key === "Escape") onCancelAddSection();
              }}
            />
            <button type="submit" title="Create section" disabled={!newSectionName.trim()}>
              <Plus size={15} />
            </button>
            <button type="button" title="Cancel" onClick={onCancelAddSection}>
              <X size={15} />
            </button>
          </form>
        ) : null}
        {sections.map((section) => (
          <button
            className={[
              section.id === activeSectionId ? "nav-item active" : "nav-item",
              draggedTaskId ? "drop-ready" : "",
              draggedSectionId === section.id ? "dragging" : "",
            ].join(" ")}
            key={section.id}
            draggable
            onClick={() => onSelectSection(section.id)}
            onDragStart={() => onSectionDragStart(section.id)}
            onDragEnd={onSectionDragEnd}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (draggedSectionId) {
                onReorderSection(section.id);
                return;
              }
              onDropTaskToSection(section.id);
            }}
          >
            <GripVertical size={16} />
            {section.name}
            <span>{sectionCounts[section.id] ?? 0}</span>
          </button>
        ))}
      </nav>

      <div className="side-heading">
        <span>Sources</span>
        <button onClick={onSync}>
          <Database size={14} />
          Sync all
        </button>
      </div>
      <div className="source-list">
        {enabledPlugins.map((plugin) => (
          <button
            key={plugin.id}
            className={activeSources.includes(plugin.id) ? "source-row selected" : "source-row"}
            onClick={() => onSelectSource(plugin.id)}
          >
            <span className="source-icon" style={{ "--source": plugin.color } as React.CSSProperties}>
              {sourceIcon(plugin.id)}
            </span>
            {plugin.name}
            <span>{tasks.filter((task) => task.sourceId === plugin.id).length}</span>
            <i />
          </button>
        ))}
      </div>

      <button className="manage-row" onClick={onOpenSources}>
        <Settings size={16} />
        Manage sources
      </button>
      <details className="profile-menu">
        <summary className="profile">
          <Avatar user={activeUser} />
          <div>
          <strong>{activeUser?.name ?? "No user"}</strong>
            <span>{activeUser?.username ?? activeUser?.email ?? activeUser?.name ?? "No user"} · {syncState}</span>
          </div>
        </summary>
        <div className="profile-menu-panel">
          <button onClick={onOpenAccount}>Account</button>
          <button onClick={onOpenSettings}>Settings</button>
          <button onClick={onLogout}>Log out</button>
        </div>
      </details>
    </aside>
  );
}

function Avatar({ user }: { user?: User }) {
  return user?.avatarUrl ? <img className="avatar" src={user.avatarUrl} alt="" /> : <div className="avatar">{initialsForName(user?.name)}</div>;
}

function AccountDialog({
  user,
  onClose,
  onSave,
}: {
  user: User;
  onClose: () => void;
  onSave: (payload: Parameters<typeof updateAccount>[0]) => Promise<void>;
}) {
  const [name, setName] = useState(user.name);
  const [username, setUsername] = useState(user.username ?? "");
  const [email, setEmail] = useState(user.email ?? "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      await onSave({
        name,
        username,
        email,
        currentPassword,
        newPassword,
      });
      onClose();
    } catch {
      setError("Account save failed");
    }
  }

  return (
    <div className="modal-backdrop">
      <form className="settings-modal" onSubmit={submit}>
        <header>
          <div>
            <span>Account</span>
            <h2>User profile</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close account">
            <X size={18} />
          </button>
        </header>
        <label>
          Name
          <input value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          Username
          <input value={username} onChange={(event) => setUsername(event.target.value)} />
        </label>
        <label>
          Email
          <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <div className="modal-hint">Email controls Gravatar avatar.</div>
        <label>
          Current password
          <input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
        </label>
        <label>
          New password
          <input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
        </label>
        {error ? <p className="auth-error">{error}</p> : null}
        <footer>
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-action" disabled={!name.trim()}>
            Save
          </button>
        </footer>
      </form>
    </div>
  );
}

function SettingsDialog({
  preferences,
  onPreferencesChange,
  onOpenSources,
  onExportBackup,
  onRestoreBackup,
  onClose,
}: {
  preferences: UserPreferences;
  onPreferencesChange: (preferences: UserPreferences) => void;
  onOpenSources: () => void;
  onExportBackup: () => Promise<void>;
  onRestoreBackup: (file: File) => Promise<void>;
  onClose: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState("");

  function updatePreference<Key extends keyof UserPreferences>(key: Key, value: UserPreferences[Key]) {
    onPreferencesChange({ ...preferences, [key]: value });
  }

  async function restoreFile(file: File | undefined) {
    if (!file) return;
    setBusy("Restoring...");
    await onRestoreBackup(file).finally(() => setBusy(""));
    onClose();
  }

  return (
    <div className="modal-backdrop">
      <section className="settings-modal">
        <header>
          <div>
            <span>Settings</span>
            <h2>Preferences</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close settings">
            <X size={18} />
          </button>
        </header>
        <section className="settings-group">
          <h3>Diary sort</h3>
          <label>
            Days
            <select
              value={preferences.diaryDayOrder}
              onChange={(event) => updatePreference("diaryDayOrder", event.target.value as UserPreferences["diaryDayOrder"])}
            >
              <option value="newest-first">Newest first</option>
              <option value="oldest-first">Oldest first</option>
            </select>
          </label>
          <label>
            Entries
            <select
              value={preferences.diaryEntryOrder}
              onChange={(event) => updatePreference("diaryEntryOrder", event.target.value as UserPreferences["diaryEntryOrder"])}
            >
              <option value="newest-first">Newest first</option>
              <option value="oldest-first">Oldest first</option>
            </select>
          </label>
          <label>
            New items
            <select
              value={preferences.diaryNewItemPosition}
              onChange={(event) =>
                updatePreference("diaryNewItemPosition", event.target.value as UserPreferences["diaryNewItemPosition"])
              }
            >
              <option value="first">First in day</option>
              <option value="last">Last in day</option>
            </select>
          </label>
        </section>
        <section className="settings-actions">
          <button onClick={onOpenSources}>
            <Settings size={16} />
            Manage sources
          </button>
          <button onClick={() => onExportBackup()}>
            <Download size={16} />
            Backup
          </button>
          <button onClick={() => fileInputRef.current?.click()}>
            <Upload size={16} />
            Restore
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            hidden
            onChange={(event) => restoreFile(event.target.files?.[0])}
          />
        </section>
        {busy ? <p className="modal-hint">{busy}</p> : null}
      </section>
    </div>
  );
}

function TaskSection({
  section,
  sectionRef,
  tasks,
  connections,
  selectedTaskIds,
  isCollapsed,
  draggedTaskIds,
  onDeleteSection,
  onToggleCollapsed,
  onSelect,
  onSetTaskState,
  onAddTask,
  onDragStart,
  onDropTask,
}: {
  section: Section;
  sectionRef: (node: HTMLElement | null) => void;
  tasks: TodoTask[];
  connections: SourceConnection[];
  selectedTaskIds: Set<string>;
  isCollapsed: boolean;
  draggedTaskIds: string[];
  onDeleteSection: (sectionId: SectionId) => void;
  onToggleCollapsed: (sectionId: SectionId) => void;
  onSelect: (taskId: string, event: React.MouseEvent) => void;
  onSetTaskState: (taskId: string, state: TaskState) => void;
  onAddTask: (title: string) => void;
  onDragStart: (taskId: string) => void;
  onDropTask: (targetIndex: number) => void;
}) {
  return (
    <section
      ref={sectionRef}
      className={isCollapsed ? "task-section collapsed" : "task-section"}
      onDragOver={(event) => event.preventDefault()}
      onDrop={() => onDropTask(tasks.length)}
    >
      <div className="section-title">
        <button
          className="section-toggle"
          title={isCollapsed ? "Expand section" : "Collapse section"}
          aria-label={isCollapsed ? `Expand ${section.name}` : `Collapse ${section.name}`}
          onClick={() => onToggleCollapsed(section.id)}
        >
          <ChevronDown size={17} />
        </button>
        <h2>{section.name}</h2>
        <span>{tasks.length}</span>
        <div className="section-actions">
          <button title="Delete section" onClick={() => onDeleteSection(section.id)}>
            <Trash2 size={16} />
          </button>
          <button title="More">
            <MoreHorizontal size={17} />
          </button>
        </div>
      </div>
      {!isCollapsed ? (
        <div className="task-list">
          {tasks.map((task, index) => (
            <article
              key={task.id}
              draggable
              onDragStart={() => onDragStart(task.id)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.stopPropagation();
                onDropTask(index);
              }}
              onClick={(event) => onSelect(task.id, event)}
              className={[
                "task-row",
                selectedTaskIds.has(task.id) ? "selected" : "",
                draggedTaskIds.includes(task.id) ? "dragging" : "",
                task.state === "Done" || task.completed ? "done" : "",
              ].join(" ")}
            >
              <GripVertical className="drag-handle" size={18} />
              <button
                className="check-button"
                aria-label={task.state === "Done" || task.completed ? `Reopen ${task.title}` : `Complete ${task.title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onSetTaskState(task.id, task.state === "Done" || task.completed ? "Todo" : "Done");
                }}
              >
                {task.state === "Done" || task.completed ? <CheckCircle2 size={15} /> : null}
              </button>
              <h3>{task.title}</h3>
              <span className="priority-cell">
                {task.state}
              </span>
              <time>{task.due}</time>
            </article>
          ))}
          <form
            className="add-task-inline"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const input = form.elements.namedItem("taskTitle") as HTMLInputElement;
              onAddTask(input.value);
              input.value = "";
            }}
          >
            <Plus size={16} />
            <input name="taskTitle" placeholder="Add task" />
          </form>
        </div>
      ) : null}
    </section>
  );
}

function DiaryView({
  items,
  preferences,
  newNote,
  draggedItemId,
  editingItemId,
  editingText,
  onNewNoteChange,
  onAddNote,
  onPreferencesChange,
  onDragStart,
  onDragEnd,
  onReorder,
  onDropToDate,
  onStartEdit,
  onEditingTextChange,
  onSaveEdit,
  onCancelEdit,
  onDeleteItem,
  onSetNoteState,
  onSelectTask,
  onMoveItem,
  onCompleteTask,
}: {
  items: DiaryItem[];
  preferences: UserPreferences;
  newNote: string;
  draggedItemId: string | null;
  editingItemId: string | null;
  editingText: string;
  onNewNoteChange: (value: string) => void;
  onAddNote: () => void;
  onPreferencesChange: (preferences: UserPreferences) => void;
  onDragStart: (itemId: string) => void;
  onDragEnd: () => void;
  onReorder: (targetItemId: string) => void;
  onDropToDate: (date: string) => void;
  onStartEdit: (item: DiaryItem) => void;
  onEditingTextChange: (value: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onDeleteItem: (itemId: string) => void;
  onSetNoteState: (itemId: string, noteState: DiaryNoteState) => void;
  onSelectTask: (taskId: string) => void;
  onMoveItem: (itemId: string, date: string) => void;
  onCompleteTask: (item: DiaryItem) => void;
}) {
  const today = todayKey();
  const dayDirection = preferences.diaryDayOrder === "newest-first" ? -1 : 1;
  const dateKeys = [...new Set([...items.map((item) => item.date), today])].sort((a, b) => dayDirection * a.localeCompare(b));
  const weekKeys = [...new Set(dateKeys.map(formatDiaryWeek))];
  const itemsByDate = items.reduce<Record<string, DiaryItem[]>>((acc, item) => {
    acc[item.date] ??= [];
    acc[item.date].push(item);
    return acc;
  }, {});

  function sortedDayItems(date: string) {
    return [...(itemsByDate[date] ?? [])].sort((a, b) => {
      const manualOrder = a.sort - b.sort || a.createdAt.localeCompare(b.createdAt);
      return preferences.diaryEntryOrder === "newest-first" ? manualOrder : -manualOrder;
    });
  }

  function updatePreference<Key extends keyof UserPreferences>(key: Key, value: UserPreferences[Key]) {
    onPreferencesChange({ ...preferences, [key]: value });
  }

  return (
    <section className="diary-view">
      <header className="diary-header">
        <div className="diary-title-row">
          <h1>Diary</h1>
          <details className="diary-preferences">
            <summary aria-label="Diary preferences" title="Diary preferences">
              <Settings size={16} />
            </summary>
          <div>
            <label>
              Days
              <select
                value={preferences.diaryDayOrder}
                onChange={(event) => updatePreference("diaryDayOrder", event.target.value as UserPreferences["diaryDayOrder"])}
              >
                <option value="newest-first">Newest first</option>
                <option value="oldest-first">Oldest first</option>
              </select>
            </label>
            <label>
              Entries
              <select
                value={preferences.diaryEntryOrder}
                onChange={(event) => updatePreference("diaryEntryOrder", event.target.value as UserPreferences["diaryEntryOrder"])}
              >
                <option value="newest-first">Newest first</option>
                <option value="oldest-first">Oldest first</option>
              </select>
            </label>
            <label>
              New items
              <select
                value={preferences.diaryNewItemPosition}
                onChange={(event) =>
                  updatePreference("diaryNewItemPosition", event.target.value as UserPreferences["diaryNewItemPosition"])
                }
              >
                <option value="first">First in day</option>
                <option value="last">Last in day</option>
              </select>
            </label>
          </div>
          </details>
        </div>
      </header>

      <div className="diary-scroll">
        {items.length === 0 ? (
          <section className="diary-empty">
            <BookOpen size={28} />
            <h2>No diary entries yet</h2>
            <p>Use “Working on this” from a task, or add a note here.</p>
          </section>
        ) : null}
        {weekKeys.map((week) => (
          <section className="diary-week" key={week}>
            <h2>{week}</h2>
            {dateKeys.filter((date) => formatDiaryWeek(date) === week).map((date) => {
              const dayItems = sortedDayItems(date);
              const noteEntry = date === today ? (
                <form
                  className="diary-inline-note"
                  onDrop={(event) => event.stopPropagation()}
                  onSubmit={(event) => {
                    event.preventDefault();
                    onAddNote();
                  }}
                >
                  <GripVertical className="diary-grip" size={17} />
                  <input
                    value={newNote}
                    onChange={(event) => onNewNoteChange(event.target.value)}
                    placeholder="Click and type a note..."
                  />
                </form>
              ) : null;

              return (
              <section
                className="diary-day"
                key={date}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  onDropToDate(date);
                }}
              >
                <h3>{formatDiaryDay(date)}</h3>
                <div className="diary-items">
                  {preferences.diaryNewItemPosition === "first" ? noteEntry : null}
                  {dayItems.map((item) => (
                    <DiaryEntry
                      key={item.id}
                      item={item}
                      isDragging={draggedItemId === item.id}
                      isEditing={editingItemId === item.id}
                      editingText={editingText}
                      onDragStart={onDragStart}
                      onDragEnd={onDragEnd}
                      onReorder={onReorder}
                      onStartEdit={onStartEdit}
                      onEditingTextChange={onEditingTextChange}
                      onSaveEdit={onSaveEdit}
                      onCancelEdit={onCancelEdit}
                      onDeleteItem={onDeleteItem}
                      onSetNoteState={onSetNoteState}
                      onSelectTask={onSelectTask}
                      onMoveItem={onMoveItem}
                      onCompleteTask={onCompleteTask}
                    />
                  ))}
                  {preferences.diaryNewItemPosition === "last" ? noteEntry : null}
                </div>
              </section>
              );
            })}
          </section>
        ))}
      </div>
    </section>
  );
}

function renderMarkdown(text: string) {
  const lines = text.split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let listItems: string[] = [];

  const flushList = () => {
    if (listItems.length === 0) return;
    nodes.push(
      <ul key={`list-${nodes.length}`}>
        {listItems.map((item, index) => (
          <li key={index}>{renderInlineMarkdown(item)}</li>
        ))}
      </ul>,
    );
    listItems = [];
  };

  lines.forEach((line, index) => {
    const listMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (listMatch) {
      listItems.push(listMatch[1]);
      return;
    }
    flushList();
    if (!line.trim()) {
      nodes.push(<br key={`br-${index}`} />);
      return;
    }
    nodes.push(<p key={`p-${index}`}>{renderInlineMarkdown(line)}</p>);
  });
  flushList();
  return nodes;
}

function renderInlineMarkdown(text: string) {
  const nodes: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let cursor = 0;
  text.replace(pattern, (match, _capture, offset) => {
    if (offset > cursor) nodes.push(text.slice(cursor, offset));
    if (match.startsWith("**")) {
      nodes.push(<strong key={offset}>{match.slice(2, -2)}</strong>);
    } else if (match.startsWith("`")) {
      nodes.push(<code key={offset}>{match.slice(1, -1)}</code>);
    } else {
      const link = match.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      nodes.push(
        <a key={offset} href={link?.[2]} target="_blank" rel="noreferrer">
          {link?.[1]}
        </a>,
      );
    }
    cursor = offset + match.length;
    return match;
  });
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function diaryNoteState(item: DiaryItem): DiaryNoteState {
  return item.noteState ?? (item.completed ? "checked" : "none");
}

function noteContentClass(item: DiaryItem) {
  const state = diaryNoteState(item);
  return ["note-content", state !== "none" ? `state-${state}` : ""].join(" ");
}

function noteStateIcon(state: DiaryNoteState) {
  if (state === "checked") return <CheckCircle2 size={16} />;
  if (state === "important") return <span className="note-important-mark">!</span>;
  return <Circle size={16} />;
}

function NoteStatePicker({
  item,
  onSetNoteState,
}: {
  item: DiaryItem;
  onSetNoteState: (itemId: string, noteState: DiaryNoteState) => void;
}) {
  const currentState = diaryNoteState(item);
  const states: Array<{ state: DiaryNoteState; label: string }> = [
    { state: "none", label: "No state" },
    { state: "todo", label: "Todo" },
    { state: "checked", label: "Done" },
    { state: "important", label: "Important" },
  ];

  return (
    <div className="note-state-control">
      <button
        className="note-todo-toggle"
        aria-label="Set note state"
        onClick={() => onSetNoteState(item.id, currentState === "checked" ? "todo" : "checked")}
      >
        {noteStateIcon(currentState)}
      </button>
      <div className="note-state-picker">
        {states.map(({ state, label }) => (
          <button
            key={state}
            className={state === currentState ? "active" : ""}
            title={label}
            aria-label={label}
            onClick={() => onSetNoteState(item.id, state)}
          >
            {noteStateIcon(state)}
          </button>
        ))}
      </div>
    </div>
  );
}

function DiaryEntry({
  item,
  isDragging,
  isEditing,
  editingText,
  onDragStart,
  onDragEnd,
  onReorder,
  onStartEdit,
  onEditingTextChange,
  onSaveEdit,
  onCancelEdit,
  onDeleteItem,
  onSetNoteState,
  onSelectTask,
  onMoveItem,
  onCompleteTask,
}: {
  item: DiaryItem;
  isDragging: boolean;
  isEditing: boolean;
  editingText: string;
  onDragStart: (itemId: string) => void;
  onDragEnd: () => void;
  onReorder: (targetItemId: string) => void;
  onStartEdit: (item: DiaryItem) => void;
  onEditingTextChange: (value: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onDeleteItem: (itemId: string) => void;
  onSetNoteState: (itemId: string, noteState: DiaryNoteState) => void;
  onSelectTask: (taskId: string) => void;
  onMoveItem: (itemId: string, date: string) => void;
  onCompleteTask: (item: DiaryItem) => void;
}) {
  return (
    <article
      draggable={!isEditing}
      className={[
        "diary-item",
        item.type === "note" ? "note-entry" : "task-entry",
        isDragging ? "dragging" : "",
      ].join(" ")}
      onDragStart={() => onDragStart(item.id)}
      onDragEnd={onDragEnd}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onReorder(item.id);
      }}
      onClick={() => {
        if (item.type === "task" && item.taskId) onSelectTask(item.taskId);
      }}
    >
      <GripVertical className="diary-grip" size={17} />
      {isEditing ? (
        <form
          className="diary-edit-form"
          onSubmit={(event) => {
            event.preventDefault();
            onSaveEdit();
          }}
        >
          <textarea
            autoFocus
            value={editingText}
            onChange={(event) => onEditingTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onCancelEdit();
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") onSaveEdit();
            }}
          />
          <div>
            <button type="submit">Save</button>
            <button type="button" onClick={onCancelEdit}>Cancel</button>
          </div>
        </form>
      ) : item.type === "note" ? (
        <>
          <div className={noteContentClass(item)}>
            <NoteStatePicker item={item} onSetNoteState={onSetNoteState} />
            <div className="note-markdown">{renderMarkdown(item.text)}</div>
          </div>
          <DiaryItemMenu item={item} onStartEdit={onStartEdit} onDeleteItem={onDeleteItem} onMoveItem={onMoveItem} />
        </>
      ) : (
        <>
          <div>
            <strong>{item.taskTitle}</strong>
            <span className={item.text === "Completed" ? "diary-task-status completed" : "diary-task-status"}>{item.text}</span>
          </div>
          {item.text !== "Completed" ? (
            <button
              className="diary-complete-button"
              onClick={(event) => {
                event.stopPropagation();
                onCompleteTask(item);
              }}
            >
              <CheckCircle2 size={15} />
              Complete
            </button>
          ) : (
            <span />
          )}
          <DiaryItemMenu item={item} onStartEdit={onStartEdit} onDeleteItem={onDeleteItem} onMoveItem={onMoveItem} />
        </>
      )}
    </article>
  );
}

function DiaryItemMenu({
  item,
  onStartEdit,
  onDeleteItem,
  onMoveItem,
}: {
  item: DiaryItem;
  onStartEdit: (item: DiaryItem) => void;
  onDeleteItem: (itemId: string) => void;
  onMoveItem: (itemId: string, date: string) => void;
}) {
  const [isMoving, setIsMoving] = useState(false);
  const weekdays = ["m", "t", "w", "t", "f", "s", "s"];
  const today = todayKey();

  return (
    <details
      className="diary-menu"
      onClick={(event) => event.stopPropagation()}
      onToggle={(event) => !event.currentTarget.open && setIsMoving(false)}
    >
      <summary aria-label="Diary item actions">
        <MoreHorizontal size={17} />
      </summary>
      <div className={isMoving ? "diary-menu-panel move-panel" : "diary-menu-panel"}>
        {!isMoving ? (
          <>
            {item.type === "note" ? <button onClick={() => onStartEdit(item)}>Edit</button> : null}
            <button onClick={() => setIsMoving(true)}>Move to date</button>
            <button onClick={() => onDeleteItem(item.id)}>{item.type === "task" ? "Remove entry" : "Delete"}</button>
          </>
        ) : (
          <>
            <label>
              Date
              <input type="date" value={item.date} onChange={(event) => onMoveItem(item.id, event.target.value)} />
            </label>
            <div className="quick-date-row">
              <button onClick={() => onMoveItem(item.id, addDays(today, -1))}>yesterday</button>
              <button onClick={() => onMoveItem(item.id, addDays(today, 1))}>tomorrow</button>
            </div>
            <div className="weekday-grid">
              <span>last</span>
              {weekdays.map((label, index) => (
                <button key={`last-${index}`} onClick={() => onMoveItem(item.id, weekdayDate(today, index, "last"))}>
                  {label}
                </button>
              ))}
              <span>next</span>
              {weekdays.map((label, index) => (
                <button key={`next-${index}`} onClick={() => onMoveItem(item.id, weekdayDate(today, index, "next"))}>
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </details>
  );
}

function SourceManager({
  connections,
  tasks,
  onBack,
  onToggle,
  onUpdate,
  onUpdateSetting,
  onAddConnection,
  onDeleteConnection,
}: {
  connections: SourceConnection[];
  tasks: TodoTask[];
  onBack: () => void;
  onToggle: (connectionId: string) => void;
  onUpdate: (connectionId: string, patch: Partial<SourceConnection>) => void;
  onUpdateSetting: (connectionId: string, key: string, value: string) => void;
  onAddConnection: (sourceId: SourceId) => void;
  onDeleteConnection: (connectionId: string) => void;
}) {
  return (
    <section className="source-manager">
      <header className="source-manager-header">
        <div>
          <button className="close-sources" onClick={onBack}>
            <X size={17} />
            Back to tasks
          </button>
          <h1>Manage sources</h1>
          <p>Configure plugins, connection state, and source-owned task sync.</p>
        </div>
      </header>

      <div className="source-plugin-list">
        {pluginsWithMockLast().map((plugin) => {
          const pluginConnections = connections.filter((connection) => connection.sourceId === plugin.id);

          return (
            <section className="source-plugin-group" key={plugin.id}>
              <header>
                <span className="source-icon large" style={{ "--source": plugin.color } as React.CSSProperties}>
                  {sourceIcon(plugin.id)}
                </span>
                <div>
                  <h2>{plugin.name}</h2>
                  <span>{plugin.supportsMultipleAccounts ? "Multiple accounts supported" : "Single local connection"}</span>
                </div>
                {plugin.supportsMultipleAccounts ? (
                  <button className="add-account-button" onClick={() => onAddConnection(plugin.id)}>
                    <Plus size={16} />
                    Add account
                  </button>
                ) : null}
              </header>

              <div className="source-config-grid">
                {pluginConnections.map((connection) => {
                  const count = tasks.filter((task) => task.connectionId === connection.id).length;

                  return (
                    <article className="source-config-card" key={connection.id}>
                      <header>
                        <div>
                          <input
                            className="connection-name-input"
                            value={connection.displayName}
                            onChange={(event) => onUpdate(connection.id, { displayName: event.target.value })}
                            aria-label={`${plugin.name} account name`}
                          />
                          <span className={`status-dot ${connection.status}`}>{connection.status}</span>
                        </div>
                        <button className="toggle-button" onClick={() => onToggle(connection.id)}>
                          {connection.enabled ? <ToggleRight size={38} /> : <ToggleLeft size={38} />}
                          <span>{connection.enabled ? "Enabled" : "Disabled"}</span>
                        </button>
                      </header>

                      <div className="source-stats">
                        <div>
                          <span>Tasks</span>
                          <strong>{count}</strong>
                        </div>
                        <div>
                          <span>Last sync</span>
                          <strong>{connection.lastSync}</strong>
                        </div>
                        <div>
                          <span>Writebacks</span>
                          <strong>Off</strong>
                        </div>
                      </div>

                      <SourceSettingsForm connection={connection} onUpdateSetting={onUpdateSetting} />
                      {connection.settings.syncError ? (
                        <p className="sync-error">{connection.settings.syncError}</p>
                      ) : null}

                      <footer>
                        <button onClick={() => onUpdate(connection.id, { status: "connected", lastSync: "Just now" })}>
                          <ShieldCheck size={16} />
                          Test connection
                        </button>
                        {plugin.supportsMultipleAccounts ? (
                          <button className="danger-button" onClick={() => onDeleteConnection(connection.id)}>
                            <Trash2 size={16} />
                            Delete
                          </button>
                        ) : (
                          <button>
                            <ExternalLink size={16} />
                            Open docs
                          </button>
                        )}
                      </footer>
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </section>
  );
}

function SourceSettingsForm({
  connection,
  onUpdateSetting,
}: {
  connection: SourceConnection;
  onUpdateSetting: (connectionId: string, key: string, value: string) => void;
}) {
  if (connection.sourceId === "todoist") {
    return (
      <div className="source-form">
        <label>
          Todoist API token
          <input
            value={connection.settings.token ?? ""}
            onChange={(event) => onUpdateSetting(connection.id, "token", event.target.value)}
            placeholder="Paste API token"
          />
        </label>
      </div>
    );
  }

  if (connection.sourceId === "jira") {
    return (
      <div className="source-form">
        <label>
          Jira site URL
          <input
            value={connection.settings.siteUrl ?? ""}
            onChange={(event) => onUpdateSetting(connection.id, "siteUrl", event.target.value)}
            placeholder="https://your-team.atlassian.net"
          />
        </label>
        <label>
          Email
          <input
            value={connection.settings.email ?? ""}
            onChange={(event) => onUpdateSetting(connection.id, "email", event.target.value)}
            placeholder="name@company.com"
          />
        </label>
        <label>
          API token
          <input
            value={connection.settings.apiToken ?? ""}
            onChange={(event) => onUpdateSetting(connection.id, "apiToken", event.target.value)}
            placeholder="Paste API token"
          />
        </label>
        <label>
          JQL
          <input
            value={connection.settings.jql ?? ""}
            onChange={(event) => onUpdateSetting(connection.id, "jql", event.target.value)}
            placeholder="assignee = currentUser() AND resolution = Unresolved"
          />
        </label>
        <label>
          Todo status
          <input
            value={connection.settings.todoStateName ?? "To Do"}
            onChange={(event) => onUpdateSetting(connection.id, "todoStateName", event.target.value)}
            placeholder="To Do"
          />
        </label>
        <label>
          In-progress status
          <input
            value={connection.settings.inProgressStateName ?? "In Progress"}
            onChange={(event) => onUpdateSetting(connection.id, "inProgressStateName", event.target.value)}
            placeholder="In Progress"
          />
        </label>
        <label>
          Done status
          <input
            value={connection.settings.doneStateName ?? "Done"}
            onChange={(event) => onUpdateSetting(connection.id, "doneStateName", event.target.value)}
            placeholder="Done"
          />
        </label>
      </div>
    );
  }

  return null;
}

function DetailPanel({
  task,
  section,
  connection,
  onSetTaskState,
  onDeleteTask,
  onClose,
  onWorkOnTask,
}: {
  task: TodoTask;
  section?: Section;
  connection?: SourceConnection;
  onSetTaskState: (taskId: string, state: TaskState) => void;
  onDeleteTask: (taskId: string) => void;
  onClose: () => void;
  onWorkOnTask: (task: TodoTask) => void;
}) {
  const source = sourceMeta(task.sourceId);
  const taskState = task.state ?? (task.completed ? "Done" : "Todo");

  return (
    <aside className="detail-panel">
      <header className="detail-toolbar">
        <button title="Close panel" onClick={onClose}>
          <PanelRightClose size={18} />
        </button>
        <div>
          <button title="Star">
            <Star size={18} />
          </button>
          <button title="Copy link">
            <Link2 size={18} />
          </button>
          <button title="More">
            <MoreHorizontal size={18} />
          </button>
        </div>
      </header>

      <div className="detail-source">
        <span className="source-chip solid" style={{ "--source": source.color } as React.CSSProperties}>
          {sourceIcon(source.id)}
          {source.name}
        </span>
        <span>{connection?.displayName ?? task.project}</span>
      </div>

      <h1>{task.title}</h1>
      <button className="working-button" onClick={() => onWorkOnTask(task)}>
        <BookOpen size={16} />
        Working on this
      </button>
      <label className="complete-row">
        <input
          type="checkbox"
          checked={taskState === "Done"}
          onChange={() => onSetTaskState(task.id, taskState === "Done" ? "Todo" : "Done")}
        />
        {taskState === "Done" ? "Mark not done" : "Mark complete"}
      </label>

      <div className="detail-grid">
        <div>
          <span>Status</span>
          <strong>
            <select value={taskState} onChange={(event) => onSetTaskState(task.id, event.target.value as TaskState)}>
              <option>Todo</option>
              <option>In Progress</option>
              <option>Done</option>
            </select>
          </strong>
        </div>
        <div>
          <span>Priority</span>
          <strong>{priorityIcon(task.priority)} {task.priority}</strong>
        </div>
        <div>
          <span>Due</span>
          <strong><CalendarDays size={15} /> {task.due}</strong>
        </div>
        <div>
          <span>Section</span>
          <strong><Tag size={15} /> {section?.name ?? "Unsorted"}</strong>
        </div>
      </div>

      <div className="tabs">
        <button className="active">Details</button>
        <button>Subtasks <span>1</span></button>
        <button>Activity</button>
      </div>

      <section className="detail-section">
        <h2>Description</h2>
        <p>{task.notes}</p>
        <ul>
          <li>Ordering and section are stored in local IndexedDB.</li>
          <li>Source task data remains plugin-owned.</li>
          <li>Manual moves persist after reload.</li>
        </ul>
      </section>

      <section className="detail-section">
        <h2>Links</h2>
        <a href={task.url}>
          <Sparkles size={16} />
          {task.externalId}
          <span>{task.title}</span>
        </a>
      </section>

      <section className="metadata">
        <h2>Metadata</h2>
        <div><span>Project</span><strong>{task.project}</strong></div>
        <div><span>Labels</span><strong>{task.labels.map((label) => <em key={label}>{label}</em>)}</strong></div>
        <div><span>Source</span><strong>{source.name}</strong></div>
        <div><span>Account</span><strong>{connection?.displayName ?? "Default"}</strong></div>
        <div><span>Created</span><strong>May 16, 2026, 8:42 AM</strong></div>
        <div><span>Updated</span><strong>Today, 10:19 AM</strong></div>
      </section>

      <footer>
        <button>Open in {source.name}</button>
        <button className="danger-button" onClick={() => onDeleteTask(task.id)}>
          <Trash2 size={18} />
          Delete
        </button>
      </footer>
    </aside>
  );
}

function EmptyDetailPanel() {
  return (
    <aside className="detail-panel empty-detail">
      <div>
        <Database size={28} />
        <h1>No task selected</h1>
        <p>Enable a source and sync to pull tasks into your sections.</p>
      </div>
    </aside>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
