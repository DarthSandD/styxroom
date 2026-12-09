import { act, fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import { TOOLTIP_DELAY } from "./tooltip";

/** jsdom 没有 PointerEvent：用 MouseEvent 补一个带 pointerType 的，Tooltip 只认鼠标悬停 */
class HoverPointerEvent extends MouseEvent {
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? "mouse";
  }
}

/**
 * 测试里看一个元素的悬停提示（<Tooltip>）：把鼠标移上去、等提示出来、读出文字，再移开。
 * 没有提示（或 overflowOnly 的文字没被截断）时返回 null。假计时器和真计时器都能用。
 * When nested inside another element with a tooltip (a tag inside a room row), pass from: the mouse
 * moved over from elsewhere in the same row, so only the inner one shows a tooltip. Without it, one
 * pointerover makes both the inner and outer act freshly hovered, and the outer one, triggering later,
 * covers the inner one. With from, fire pointerout on from (with relatedTarget): React ignores a
 * pointerover whose relatedTarget lands on a node it manages
 */
export async function hoverTooltip(
  element: Element,
  { from }: { from?: Element } = {},
): Promise<string | null> {
  if (from)
    fireEvent(from, new HoverPointerEvent("pointerout", { bubbles: true, relatedTarget: element }));
  else fireEvent(element, new HoverPointerEvent("pointerover", { bubbles: true }));
  if (vi.isFakeTimers()) {
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_DELAY);
    });
  } else {
    await act(() => new Promise((resolve) => setTimeout(resolve, TOOLTIP_DELAY + 20)));
  }
  const text = document.querySelector('[role="tooltip"]')?.textContent ?? null;
  if (from)
    fireEvent(element, new HoverPointerEvent("pointerout", { bubbles: true, relatedTarget: from }));
  else fireEvent(element, new HoverPointerEvent("pointerout", { bubbles: true }));
  return text;
}
