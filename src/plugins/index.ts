import { jiraPlugin } from "./jira";
import { mockPlugin } from "./mock";
import { todoistPlugin } from "./todoist";

export const taskPlugins = [mockPlugin, todoistPlugin, jiraPlugin];
