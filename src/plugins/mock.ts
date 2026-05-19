import { seedTasks } from "../data/seed";
import type { SourcePlugin } from "../types";

export const mockPlugin: SourcePlugin = {
  id: "mock",
  name: "Mock",
  color: "#64748b",
  supportsMultipleAccounts: false,
  sync: async (connection) => seedTasks.filter((task) => task.connectionId === connection.id),
  setTaskState: async () => {},
  deleteTask: async () => {},
};
