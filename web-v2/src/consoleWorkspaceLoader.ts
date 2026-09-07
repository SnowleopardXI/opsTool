import type {
  ConsoleSessionController,
  ConsoleSessionOptions,
} from "./consoleWorkspace";

type ConsoleWorkspaceModule = typeof import("./consoleWorkspace");

const CONSOLE_WINDOW_NAME = "maintain-tool-console-workspace";
let loadedWorkspace: ConsoleWorkspaceModule | undefined;
let workspacePromise: Promise<ConsoleWorkspaceModule> | undefined;

export function reserveConsoleWorkspaceWindow(): Window | null {
  return window.open("", CONSOLE_WINDOW_NAME);
}

export function loadConsoleWorkspace(): Promise<ConsoleWorkspaceModule> {
  workspacePromise ??= import("./consoleWorkspace").then((workspace) => {
    loadedWorkspace = workspace;
    return workspace;
  });
  return workspacePromise;
}

export function isLoadedConsoleSessionActive(key: string): boolean {
  return loadedWorkspace?.isConsoleSessionActive(key) ?? false;
}

export function hasLoadedActiveConsoleSessions(): boolean {
  return loadedWorkspace?.hasActiveConsoleSessions() ?? false;
}

export function closeLoadedConsoleWorkspace(): void {
  loadedWorkspace?.closeConsoleWorkspace();
}

export async function createConsoleSession(
  options: ConsoleSessionOptions,
  popup: Window,
): Promise<ConsoleSessionController | null> {
  try {
    const workspace = await loadConsoleWorkspace();
    if (workspace.isConsoleSessionActive(options.key)) {
      popup.focus();
      return null;
    }
    return workspace.openConsoleSession(options, popup);
  } catch (error) {
    popup.close();
    throw error;
  }
}
