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
import {
  showAlert,
  showConfirm,
  showPrompt,
  type AlertOptions,
  type ConfirmOptions,
  type PromptOptions,
} from "./shared/Dialog";

type ContextualOptions = {
  context?: string;
};

type UiAlertOptions = AlertOptions & ContextualOptions;
type UiConfirmOptions = ConfirmOptions & ContextualOptions;
type UiPromptOptions = PromptOptions & ContextualOptions;

function contextualTitle(title: string, context?: string) {
  return context ? `${title} · ${context}` : title;
}

function contextualMessage(message: string, context?: string) {
  return context ? `操作对象：${context}\n\n${message}` : message;
}

export function showUiAlert(message: string, options: UiAlertOptions = {}) {
  const { context, ...dialogOptions } = options;
  return showAlert(contextualMessage(message, context), {
    confirmLabel: "确定",
    ...dialogOptions,
    title: contextualTitle(dialogOptions.title || "提示", context),
  });
}

export function showUiConfirm(message: string, options: UiConfirmOptions = {}) {
  const { context, ...dialogOptions } = options;
  return showConfirm(contextualMessage(message, context), {
    confirmLabel: dialogOptions.danger ? "确认执行" : "确定",
    cancelLabel: "取消",
    ...dialogOptions,
    title: contextualTitle(
      dialogOptions.title || (dialogOptions.danger ? "确认危险操作" : "确认操作"),
      context,
    ),
  });
}

export function showUiPrompt(message: string, defaultValue = "", options: UiPromptOptions = {}) {
  const { context, ...dialogOptions } = options;
  return showPrompt(contextualMessage(message, context), defaultValue, {
    confirmLabel: "确定",
    cancelLabel: "取消",
    ...dialogOptions,
    title: contextualTitle(dialogOptions.title || "请输入", context),
  });
}

export function showEnglishUiAlert(message: string, options: UiAlertOptions = {}) {
  const { context, ...rest } = options;
  return showAlert(context ? `Target: ${context}\n\n${message}` : message, {
    confirmLabel: "OK", ...rest, title: contextualTitle(rest.title || "Notice", context),
  });
}

export function showEnglishUiConfirm(message: string, options: UiConfirmOptions = {}) {
  const { context, ...rest } = options;
  return showConfirm(context ? `Target: ${context}\n\n${message}` : message, {
    confirmLabel: rest.danger ? "Confirm" : "OK", cancelLabel: "Cancel", ...rest,
    title: contextualTitle(rest.title || (rest.danger ? "Confirm Destructive Action" : "Confirm Action"), context),
  });
}

export function showEnglishUiPrompt(message: string, defaultValue = "", options: UiPromptOptions = {}) {
  const { context, ...rest } = options;
  return showPrompt(context ? `Target: ${context}\n\n${message}` : message, defaultValue, {
    confirmLabel: "OK", cancelLabel: "Cancel", ...rest,
    title: contextualTitle(rest.title || "Enter Value", context),
  });
}
