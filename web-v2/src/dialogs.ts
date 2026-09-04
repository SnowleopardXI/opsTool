import {
  showAlert,
  showConfirm,
  showPrompt,
  type AlertOptions,
  type ConfirmOptions,
  type PromptOptions,
} from "../../web/src/components/Dialog";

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
