export type SourceId = "mock" | "todoist" | "jira" | "local";
export type Priority = "High" | "Medium" | "Low" | "None";
export type SectionId = string;
export type TaskState = "Todo" | "In Progress" | "Done";
export type DiaryItemType = "task" | "note";
export type DiaryNoteState = "none" | "todo" | "checked" | "important";
export type DiaryDayOrder = "newest-first" | "oldest-first";
export type DiaryEntryOrder = "newest-first" | "oldest-first";
export type DiaryNewItemPosition = "first" | "last";

export type TodoTask = {
  id: string;
  externalId: string;
  sourceId: SourceId;
  connectionId: string;
  title: string;
  priority: Priority;
  due: string;
  project: string;
  labels: string[];
  notes: string;
  url: string;
  state: TaskState;
  completed?: boolean;
};

export type Section = {
  id: SectionId;
  name: string;
  sort: number;
};

export type TaskPlacement = {
  taskId: string;
  sectionId: SectionId;
  sort: number;
};

export type SourcePlugin = {
  id: SourceId;
  name: string;
  color: string;
  supportsMultipleAccounts: boolean;
  sync: (connection: SourceConnection) => Promise<TodoTask[]>;
  setTaskState?: (connection: SourceConnection, task: TodoTask, state: TaskState) => Promise<void>;
  deleteTask?: (connection: SourceConnection, task: TodoTask) => Promise<void>;
};

export type SourceStatus = "connected" | "disconnected" | "error";

export type SourceConnection = {
  id: string;
  sourceId: SourceId;
  displayName: string;
  enabled: boolean;
  status: SourceStatus;
  lastSync: string;
  settings: Record<string, string>;
};

export type DiaryItem = {
  id: string;
  type: DiaryItemType;
  date: string;
  sort: number;
  createdAt: string;
  text: string;
  completed?: boolean;
  noteState?: DiaryNoteState;
  taskId?: string;
  taskTitle?: string;
  sourceId?: SourceId;
  connectionId?: string;
  taskUrl?: string;
};

export type UserPreferences = {
  diaryDayOrder: DiaryDayOrder;
  diaryEntryOrder: DiaryEntryOrder;
  diaryNewItemPosition: DiaryNewItemPosition;
};

export type AppSnapshot = {
  tasks: TodoTask[];
  sections: Section[];
  placements: TaskPlacement[];
  sourceConnections: SourceConnection[];
  diaryItems?: DiaryItem[];
  preferences?: UserPreferences;
};

export type User = {
  id: string;
  name: string;
  username?: string;
  email?: string;
  avatarUrl?: string;
  createdAt: string;
  hasPassword?: boolean;
};
