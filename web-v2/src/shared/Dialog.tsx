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
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { startCountdownTimer } from "./countdownTimer";

type DialogKind = "alert" | "confirm" | "prompt";

interface DialogRequest {
  kind: DialogKind;
  message: string;
  title?: string;
  defaultValue?: string;
  placeholder?: string;
  inputType?: "text" | "password";
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  confirmDelaySeconds?: number;
  confirmTone?: "default" | "action";
  responseTimeoutSeconds?: number;
  responseTimeoutLabel?: string;
  requireExplicitConfirmation?: boolean;
  adaptiveSize?: boolean;
}

interface DialogResult {
  confirmed: boolean;
  value: string;
}

const DEFAULT_TITLES: Record<DialogKind, string> = {
  alert: "Notice",
  confirm: "Confirm",
  prompt: "Input",
};

// Styles are embedded so dialogs also work inside the detached editor/diff
// browser tabs, which do not load the main stylesheet.
const DIALOG_CSS = `
:root {
  --dialog-focus-ring: var(--focus-ring, var(--focus-border, #0d6efd));
}
.mt-dialog-backdrop {
  align-items: center;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  inset: 0;
  justify-content: center;
  padding: 20px;
  position: fixed;
  z-index: 2000;
}
.mt-dialog {
  background: var(--panel-bg, var(--panel, var(--button-bg, #ffffff)));
  border: 1px solid var(--panel-border, var(--border, #dee2e6));
  border-radius: 8px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.28);
  color: var(--text, #212529);
  display: grid;
  gap: 12px;
  max-height: calc(100vh - 40px);
  max-width: 460px;
  overflow: auto;
  padding: 16px;
  width: min(100%, 460px);
}
.mt-dialog.mt-dialog-adaptive {
  max-height: min(80vh, 720px);
  max-width: min(calc(100vw - 40px), 760px);
  min-width: min(calc(100vw - 40px), 360px);
  width: fit-content;
}
.mt-dialog.mt-dialog-adaptive .mt-dialog-message {
  max-width: 72ch;
}
.mt-dialog-title {
  font-size: 16px;
  font-weight: 700;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.mt-dialog-message {
  font-size: 14px;
  line-height: 1.5;
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.mt-dialog-timeout {
  color: var(--muted, #6b7280);
  font-size: 12px;
  margin: 0;
}
.mt-dialog-timeout-block {
  display: grid;
  gap: 8px;
}
.mt-dialog-progress {
  background: color-mix(in srgb, var(--muted, #6b7280) 28%, transparent);
  border-radius: 999px;
  height: 10px;
  overflow: hidden;
  width: 100%;
}
.mt-dialog-progress-bar {
  background: var(--primary, #0d6efd);
  border-radius: inherit;
  height: 100%;
  transition: width 100ms linear;
}
.mt-dialog.mt-dialog-response-required {
  background: #171a20;
  border: 2px solid #f59e0b;
  box-shadow: 0 18px 64px rgba(0, 0, 0, 0.72), 0 0 0 4px rgba(245, 158, 11, 0.18);
  color: #f8fafc;
  gap: 16px;
  max-width: 680px;
  padding: 24px;
  width: min(100%, 680px);
}
.mt-dialog-response-required .mt-dialog-title {
  color: #fbbf24;
  font-size: 20px;
  line-height: 1.35;
}
.mt-dialog-response-required .mt-dialog-message {
  color: #f1f5f9;
  font-size: 16px;
  line-height: 1.65;
}
.mt-dialog-response-required .mt-dialog-timeout {
  background: #451a03;
  border: 1px solid #f97316;
  border-radius: 8px;
  color: #ffedd5;
  font-size: 18px;
  font-weight: 800;
  line-height: 1.4;
  padding: 12px 14px;
  text-align: center;
}
.mt-dialog-response-required .mt-dialog-progress {
  background: #3f2a12;
  border: 1px solid #92400e;
  height: 14px;
}
.mt-dialog-response-required .mt-dialog-progress-bar {
  background: linear-gradient(90deg, #dc2626, #f97316 48%, #fbbf24);
  box-shadow: 0 0 12px rgba(249, 115, 22, 0.58);
}
.mt-dialog-response-required .mt-dialog-actions button {
  font-size: 16px;
  font-weight: 750;
  min-height: 44px;
  padding: 9px 18px;
}
.mt-dialog-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
.mt-dialog input {
  background: var(--input-bg, var(--button-bg, #ffffff));
  border: 1px solid var(--panel-border, var(--border, #ced4da));
  border-radius: 6px;
  color: var(--text, #212529);
  min-height: 36px;
  padding: 7px 10px;
  width: 100%;
}
.mt-dialog-actions button {
  background: var(--button-bg, #ffffff);
  border: 1px solid var(--panel-border, var(--border, #ced4da));
  border-radius: 6px;
  color: var(--text, #212529);
  min-height: 34px;
  padding: 6px 12px;
}
.mt-dialog-actions button.mt-dialog-primary {
  background: var(--primary, #0d6efd);
  border-color: var(--primary, #0d6efd);
  color: var(--primary-text, #ffffff);
}
.mt-dialog-actions button.mt-dialog-danger {
  background: #dc3545;
  border-color: #dc3545;
  color: #ffffff;
}
.mt-dialog-actions button.mt-dialog-action {
  background: var(--run-action, #c2410c);
  border-color: var(--run-action, #c2410c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--run-action, #c2410c) 22%, transparent);
  color: #ffffff;
  font-weight: 750;
}
.mt-dialog-actions button.mt-dialog-action:hover:not(:disabled) {
  background: var(--run-action-hover, #9a3412);
  border-color: var(--run-action-hover, #9a3412);
}
.mt-dialog-actions button.mt-dialog-action:disabled {
  background: color-mix(in srgb, var(--run-action, #c2410c) 68%, var(--button-bg, #ffffff));
  border-color: color-mix(in srgb, var(--run-action, #c2410c) 68%, var(--button-bg, #ffffff));
  color: #ffffff;
}
.mt-dialog :where(button, input):focus {
  outline: none;
}
.mt-dialog :where(button, input):focus-visible:not(:disabled) {
  outline: 3px solid color-mix(in srgb, var(--dialog-focus-ring) 78%, transparent);
  outline-offset: 2px;
}
`;

function DialogView({
  request,
  onClose,
  timerWindow,
}: {
  request: DialogRequest;
  onClose: (result: DialogResult) => void;
  timerWindow: Window;
}) {
  const [value, setValue] = useState(request.defaultValue ?? "");
  const [remainingSeconds, setRemainingSeconds] = useState(Math.max(0, Math.ceil(request.confirmDelaySeconds ?? 0)));
  const responseTimeoutMilliseconds = Math.max(0, (request.responseTimeoutSeconds ?? 0) * 1000);
  const [responseRemainingMilliseconds, setResponseRemainingMilliseconds] = useState(
    responseTimeoutMilliseconds,
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const confirmReady = remainingSeconds === 0;

  useEffect(() => {
    if (request.kind === "prompt") {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if ((request.confirmDelaySeconds ?? 0) > 0) {
      cancelRef.current?.focus();
    } else {
      confirmRef.current?.focus();
    }
  }, [request.kind, request.confirmDelaySeconds]);

  useEffect(() => {
    if ((request.confirmDelaySeconds ?? 0) <= 0) return;
    const timer = window.setInterval(() => {
      setRemainingSeconds((current) => {
        if (current <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return current - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [request.confirmDelaySeconds]);

  useEffect(() => {
    if (responseTimeoutMilliseconds <= 0) return;
    return startCountdownTimer(timerWindow, responseTimeoutMilliseconds, (nextRemaining) => {
      setResponseRemainingMilliseconds(nextRemaining);
      if (nextRemaining <= 0) {
        onClose({ confirmed: false, value: "" });
      }
    });
  }, [onClose, responseTimeoutMilliseconds, timerWindow]);

  function confirm() {
    if (!confirmReady) return;
    onClose({ confirmed: true, value });
  }

  function cancel() {
    if (request.requireExplicitConfirmation) return;
    onClose({ confirmed: false, value });
  }

  return (
    <div
      className="mt-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          cancel();
        }
      }}
    >
      <style>{DIALOG_CSS}</style>
      <section
        className={`mt-dialog${request.requireExplicitConfirmation ? " mt-dialog-response-required" : ""}${request.adaptiveSize ? " mt-dialog-adaptive" : ""}`}
        role={request.requireExplicitConfirmation ? "alertdialog" : "dialog"}
        aria-modal="true"
      >
        <div className="mt-dialog-title">{request.title ?? DEFAULT_TITLES[request.kind]}</div>
        {request.message ? <p className="mt-dialog-message">{request.message}</p> : null}
        {request.kind === "prompt" ? (
          <input
            ref={inputRef}
            type={request.inputType ?? "text"}
            value={value}
            placeholder={request.placeholder}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                confirm();
              }
            }}
          />
        ) : null}
        {responseRemainingMilliseconds > 0 ? (
          <div className="mt-dialog-timeout-block">
            <p className="mt-dialog-timeout" aria-live="polite">
              {request.responseTimeoutLabel ?? "No response: closing in"} {Math.ceil(responseRemainingMilliseconds / 1000)}s
            </p>
            <div
              className="mt-dialog-progress"
              role="progressbar"
              aria-label="Response time remaining"
              aria-valuemin={0}
              aria-valuemax={responseTimeoutMilliseconds}
              aria-valuenow={Math.round(responseRemainingMilliseconds)}
            >
              <div
                className="mt-dialog-progress-bar"
                style={{
                  width: `${responseTimeoutMilliseconds > 0
                    ? (responseRemainingMilliseconds / responseTimeoutMilliseconds) * 100
                    : 0}%`,
                }}
              />
            </div>
          </div>
        ) : null}
        <div className="mt-dialog-actions">
          {request.kind !== "alert" && !request.requireExplicitConfirmation ? (
            <button ref={cancelRef} type="button" onClick={cancel}>
              {request.cancelLabel ?? "Cancel"}
            </button>
          ) : null}
          <button
            ref={confirmRef}
            type="button"
            className={request.danger ? "mt-dialog-danger" : request.confirmTone === "action" ? "mt-dialog-action" : "mt-dialog-primary"}
            disabled={!confirmReady}
            onClick={confirm}
            aria-live={remainingSeconds > 0 ? "polite" : undefined}
          >
            {request.confirmLabel ?? "OK"}{remainingSeconds > 0 ? ` (${remainingSeconds}s)` : ""}
          </button>
        </div>
      </section>
    </div>
  );
}

function showDialog(request: DialogRequest, targetWindow?: Window): Promise<DialogResult> {
  const dialogWindow = targetWindow && !targetWindow.closed ? targetWindow : window;
  return new Promise((resolve) => {
    const host = dialogWindow.document.createElement("div");
    dialogWindow.document.body.appendChild(host);
    const root = createRoot(host);
    let settled = false;

    function close(result: DialogResult) {
      if (settled) return;
      settled = true;
      resolve(result);
      // Unmount outside the React event handler to avoid re-entrancy warnings.
      window.setTimeout(() => {
        try {
          root.unmount();
        } catch {
          // The target tab document may already be gone.
        }
        host.remove();
      }, 0);
    }

    root.render(<DialogView request={request} onClose={close} timerWindow={dialogWindow} />);
  });
}

export interface AlertOptions {
  title?: string;
  confirmLabel?: string;
  targetWindow?: Window;
  adaptiveSize?: boolean;
}

export interface ConfirmOptions extends AlertOptions {
  cancelLabel?: string;
  danger?: boolean;
  confirmDelaySeconds?: number;
  confirmTone?: "default" | "action";
  responseTimeoutSeconds?: number;
  responseTimeoutLabel?: string;
  requireExplicitConfirmation?: boolean;
}

export interface PromptOptions extends ConfirmOptions {
  placeholder?: string;
  inputType?: "text" | "password";
}

export async function showAlert(message: string, options: AlertOptions = {}): Promise<void> {
  await showDialog(
    {
      kind: "alert",
      message,
      title: options.title,
      confirmLabel: options.confirmLabel,
      adaptiveSize: options.adaptiveSize,
    },
    options.targetWindow,
  );
}

export async function showConfirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  const result = await showDialog(
    {
      kind: "confirm",
      message,
      title: options.title,
      confirmLabel: options.confirmLabel,
      cancelLabel: options.cancelLabel,
      danger: options.danger,
      confirmDelaySeconds: options.confirmDelaySeconds,
      confirmTone: options.confirmTone,
      responseTimeoutSeconds: options.responseTimeoutSeconds,
      responseTimeoutLabel: options.responseTimeoutLabel,
      requireExplicitConfirmation: options.requireExplicitConfirmation,
      adaptiveSize: options.adaptiveSize,
    },
    options.targetWindow,
  );
  return result.confirmed;
}

export async function showPrompt(message: string, defaultValue = "", options: PromptOptions = {}): Promise<string | null> {
  const result = await showDialog(
    {
      kind: "prompt",
      message,
      defaultValue,
      title: options.title,
      placeholder: options.placeholder,
      inputType: options.inputType,
      confirmLabel: options.confirmLabel,
      cancelLabel: options.cancelLabel,
      danger: options.danger,
      adaptiveSize: options.adaptiveSize,
    },
    options.targetWindow,
  );
  return result.confirmed ? result.value : null;
}
