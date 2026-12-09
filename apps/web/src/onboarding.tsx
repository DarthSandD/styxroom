import { useEffect, useId, useRef } from "react";
import { DocsLink } from "./docs-link";
import { t } from "./i18n";
import { Button } from "./button";

/**
 * First-use guide: the owner opening the web UI for the first time is walked through a few
 * things — adding an agent, turning on notifications, setting an owner password (only on the
 * Styx machine or an owner device), connecting IM. It can be skipped; once done or skipped it
 * never appears again. Whether it pops up is remembered by Styx (the server records it and
 * /api/meta tells the owner): changing device, browser or clearing site data no longer brings
 * it back, and a Styx that already has an agent or a Feishu / WeChat connection (not deleted)
 * does not show it either. The local browser check stays as it was, so the genuine first-open
 * experience is unchanged (the first screen does not wait for an API call).
 */
export const ONBOARDING_STORAGE_KEY = "styxroom.onboarding";

/** Decided when the page loads: no nickname stored on this machine means first use, so mark it as awaiting the guide */
export function markOnboardingIfNew(storage: Storage, usernameKey: string): void {
  try {
    if (!storage.getItem(usernameKey) && !storage.getItem(ONBOARDING_STORAGE_KEY)) {
      storage.setItem(ONBOARDING_STORAGE_KEY, "pending");
    }
  } catch {
    // When storage is unavailable, do not guide
  }
}

export function onboardingPending(storage: Storage): boolean {
  try {
    return storage.getItem(ONBOARDING_STORAGE_KEY) === "pending";
  } catch {
    return false;
  }
}

export function finishOnboarding(storage: Storage): void {
  try {
    storage.setItem(ONBOARDING_STORAGE_KEY, "done");
  } catch {
    // If it cannot be saved it appears again next time; that does not affect use
  }
}

/** Tell the server the guide is done ("Start using" and "Skip" both count): it never pops up again on another device or browser. Throws on failure; the caller decides whether that matters */
export async function finishOnboardingOnServer(base: string, token: string): Promise<void> {
  const response = await fetch(`${base}/api/onboarding`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ state: "done" }),
  });
  if (!response.ok) throw new Error(t("请求失败 ({0})", { 0: response.status }));
}

export type OnboardingStep = {
  id: "agent" | "notifications" | "password" | "im";
  title: string;
  description: string;
  action: string;
  done: boolean;
  /** Why this step cannot be done right now (e.g. the browser does not support notifications) */
  unavailable?: string;
  onAction: (trigger: HTMLButtonElement) => void;
};

export function OnboardingGuide({
  steps,
  onClose,
}: {
  steps: readonly OnboardingStep[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const doneCount = steps.filter((step) => step.done).length;
  const allDone = doneCount === steps.length;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog?.showModal && !dialog.open) dialog.showModal();
    else dialog?.setAttribute("open", "");
    return () => dialog?.close?.();
  }, []);

  return (
    <dialog
      ref={ref}
      className="onboarding-guide"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <p className="onboarding-eyebrow">
          {t("第一次使用 · 已完成 {0}/{1}", { 0: doneCount, 1: steps.length })}
        </p>
        <h2 id={titleId}>{t("{0} 步开始用 StyxRoom", { 0: steps.length })}</h2>
        <p>{t("每一步都可以以后再做，在右侧栏和设置里都能找到。")}</p>
      </header>
      <ol className="onboarding-steps">
        {steps.map((step, index) => (
          <li key={step.id} className={step.done ? "done" : ""}>
            <span className="onboarding-step-index" aria-hidden="true">
              {step.done ? "✓" : index + 1}
            </span>
            <div>
              <strong>{step.title}</strong>
              <small>{step.unavailable ?? step.description}</small>
            </div>
            {step.done ? (
              <span className="onboarding-step-done">{t("已完成")}</span>
            ) : (
              <Button
                size="sm"
                disabled={Boolean(step.unavailable)}
                onClick={(event) => step.onAction(event.currentTarget)}
              >
                {step.action}
              </Button>
            )}
          </li>
        ))}
      </ol>
      {/* The docs link sits at the bottom, after the buttons: focus still lands on the step to do (or "Start using") when it opens; the styles lay it out on the left */}
      <footer>
        <Button variant={allDone ? "primary" : "secondary"} onClick={onClose}>
          {allDone ? t("开始使用") : t("跳过，以后再说")}
        </Button>
        <DocsLink to="home">{t("看完整文档")}</DocsLink>
      </footer>
    </dialog>
  );
}
