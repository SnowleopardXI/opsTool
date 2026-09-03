/*
 * code is far away from bugs with Hatsune Miku protecting
 * With Miku's leek and song, bugs fade into silence.
 *
 * Miku Guardian in VSCode
 *               39       39
 *              ┏┓       ┏┓
 *             ┏┛┻━━━━━━━┛┻┓
 *         ♪━━━┫   ◕   ◕   ┣━━━♪
 *             ┃     ▽     ┃
 *             ┃  ネギ ミク ┃
 *             ┗━┓       ┏━┛
 *               ┃       ┗━━━━━┓
 *               ┃  Sing Code  ┣━┓
 *               ┃  Kill BUGs  ┏━┛
 *               ┃  Build OK   ┃
 *               ┗┓┓┏━━━━━━━┳┓┏┛
 *                ┃┫┫       ┃┫┫
 *                ┗┻┛       ┗┻┛
 *
 *         ♪ Miku Miku ni shite ageru ♪
 */
export type ConsoleState = "closed" | "opening" | "ready" | "running" | "finished";

export const consoleStateText: Record<ConsoleState, string> = {
  closed: "Closed",
  opening: "Opening",
  ready: "Ready",
  running: "Running",
  finished: "Finished",
};

interface ActionRunnerPanelProps {
  targetLabel: string;
  consoleState: ConsoleState;
  consoleMessage: string;
  runButtonText: string;
  canRun: boolean;
  selectedActionRunning: boolean;
  confirmingRun: boolean;
  savingBeforeRun: boolean;
  canRemoteAccess: boolean;
  canOpenServiceShell: boolean;
  canOpenVmShell: boolean;
  activeRunning: boolean;
  canFocusConsole: boolean;
  onRun: () => void;
  onOpenServiceSsh: () => void;
  onOpenVmSsh: () => void;
  onInterrupt: () => void;
  onForceStop: () => void;
  onFocusConsole: () => void;
}

export function ActionRunnerPanel({
  targetLabel,
  consoleState,
  consoleMessage,
  runButtonText,
  canRun,
  selectedActionRunning,
  confirmingRun,
  savingBeforeRun,
  canRemoteAccess,
  canOpenServiceShell,
  canOpenVmShell,
  activeRunning,
  canFocusConsole,
  onRun,
  onOpenServiceSsh,
  onOpenVmSsh,
  onInterrupt,
  onForceStop,
  onFocusConsole,
}: ActionRunnerPanelProps) {
  return (
    <section className="panel">
      <div className="panel-title">Action Runner</div>
      <p className="muted">{targetLabel}</p>
      <p className="muted">Console: {consoleStateText[consoleState]}</p>
      <div className="button-row">
        <button
          className="primary run-action-button"
          disabled={!canRun || selectedActionRunning || confirmingRun || savingBeforeRun}
          onClick={onRun}
        >
          {runButtonText}
        </button>
        {canRemoteAccess ? (
          <>
            <button disabled={!canOpenServiceShell || savingBeforeRun} onClick={onOpenServiceSsh}>
              Open Service SSH
            </button>
            <button disabled={!canOpenVmShell || canOpenServiceShell || savingBeforeRun} onClick={onOpenVmSsh}>
              Open VM SSH
            </button>
          </>
        ) : null}
        <button disabled={!activeRunning} onClick={onInterrupt}>
          Send Ctrl+C
        </button>
        <button className="small-button danger" disabled={!activeRunning} onClick={onForceStop}>
          Force Stop
        </button>
        <button disabled={!canFocusConsole} onClick={onFocusConsole}>
          Focus Console
        </button>
      </div>
      {consoleMessage ? <p className="message">{consoleMessage}</p> : null}
    </section>
  );
}
