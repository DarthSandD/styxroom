import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Pressable } from "./pressable";
import { containsAcrossShadow } from "./ui-utils";

export type ContextMenuItem =
  | {
      label: string;
      onSelect: () => void;
      disabled?: boolean;
      danger?: boolean;
      /** 右侧的说明 */
      hint?: string;
      /** 右侧的键盘快捷键；手指操作时不显示 */
      shortcut?: string;
    }
  | "separator";

export type ContextMenuState = {
  x: number;
  y: number;
  title?: string;
  items: ContextMenuItem[];
  /** end：菜单右边对齐 x（从按钮弹出的下拉菜单靠右对齐按钮）；默认左边对齐 x */
  align?: "start" | "end";
  /** 菜单底边对齐 y，往上弹：按钮贴着窗口底部（输入框上方）时用；默认顶边对齐 y */
  above?: boolean;
  /**
   * The block the menu hangs on: the right-clicked member row / room row / message, or the "..." button.
   * The menu only closes when its list scrolls or the block leaves the page; scrolling elsewhere (the
   * chat scrolling to the bottom on a new message) does not close it. Without one, any scroll closes it
   */
  anchor?: HTMLElement;
};

/**
 * Right-click position: the mouse's right-click uses the pointer position; a keyboard trigger (menu
 * key, Shift+F10) gives coordinates of 0, so the element's bottom-left corner is used instead.
 * The menu hangs on the event's currentTarget (the row with onContextMenu bound)
 */
export function contextMenuPoint(event: MouseEvent<HTMLElement>): {
  x: number;
  y: number;
  anchor: HTMLElement;
} {
  if (event.clientX !== 0 || event.clientY !== 0)
    return { x: event.clientX, y: event.clientY, anchor: event.currentTarget };
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: rect.left + 12, y: rect.bottom, anchor: event.currentTarget };
}

/** 从「⋯」这类按钮打开：菜单贴在按钮下方、右边对齐按钮 */
export function anchoredMenuPoint(anchor: HTMLElement): {
  x: number;
  y: number;
  align: "end";
  anchor: HTMLElement;
} {
  const rect = anchor.getBoundingClientRect();
  return { x: rect.right, y: rect.bottom + 4, align: "end", anchor };
}

/** 当前真正拿着焦点的元素：焦点在 shadow root 里时 document.activeElement 只是宿主 */
function deepActiveElement(): HTMLElement | undefined {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : undefined;
}

/** A focusable element on the block the menu hangs on: the block itself, or the first control inside it (a button in a room row, the role=button block in a member row) */
function focusTargetOf(anchor: HTMLElement | undefined): HTMLElement | undefined {
  if (!anchor) return undefined;
  if (anchor.tabIndex >= 0) return anchor;
  return (
    anchor.querySelector<HTMLElement>("[tabindex], button, a[href], input, select, textarea") ??
    undefined
  );
}

/**
 * 右键菜单：贴着指针弹出、不超出窗口；↑↓ 选择、Enter 执行、Esc 或点别处关闭。
 * 关掉时焦点还给打开前的元素（菜单项自己把焦点挪去别处的，比如引用后聚焦输入框，不抢回来）
 */
export function ContextMenu({ menu, onClose }: { menu: ContextMenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | undefined>(undefined);
  // When nothing else held focus before opening (a mouse right-click does not focus the row), return to the row the menu hangs on
  if (returnFocusRef.current === undefined)
    returnFocusRef.current = deepActiveElement() ?? focusTargetOf(menu.anchor);
  useEffect(() => {
    const menuElement = ref.current;
    return () => {
      const target = returnFocusRef.current;
      const active = document.activeElement;
      const stranded =
        !active || active === document.body || Boolean(menuElement?.contains(active));
      if (target?.isConnected && stranded) target.focus({ preventScroll: true });
    };
  }, []);
  // When the row it hangs on leaves the page (a member removed from the room, the row moved to another list): the menu is about it, so close
  useEffect(() => {
    if (menu.anchor && !menu.anchor.isConnected) onClose();
  });
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });
  const actions = menu.items.filter((item) => item !== "separator");
  const [active, setActive] = useState(() => actions.findIndex((item) => !item.disabled));

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    setPosition({
      left: Math.max(
        4,
        Math.min(menu.align === "end" ? menu.x - width : menu.x, window.innerWidth - width - 4),
      ),
      top: Math.max(
        4,
        Math.min(menu.above ? menu.y - height : menu.y, window.innerHeight - height - 4),
      ),
    });
    element.focus();
  }, [menu]);

  useEffect(() => {
    const close = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      onClose();
    };
    // Only close when the row the menu hangs on scrolls away with it; the chat scrolling to the bottom on a new message, or another panel refreshing, leaves the menu alone
    const closeIfAnchorScrolled = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      if (!menu.anchor || containsAcrossShadow(event.target, menu.anchor)) onClose();
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("scroll", closeIfAnchorScrolled, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("scroll", closeIfAnchorScrolled, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [menu.anchor, onClose]);

  const run = (index: number) => {
    const item = actions[index];
    if (!item || item.disabled) return;
    onClose();
    item.onSelect();
  };
  const step = (direction: 1 | -1) => {
    if (!actions.some((item) => !item.disabled)) return;
    let next = active;
    do next = (next + direction + actions.length) % actions.length;
    while (actions[next]!.disabled);
    setActive(next);
  };

  let actionIndex = -1;
  return createPortal(
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      aria-label={menu.title}
      tabIndex={-1}
      style={position}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") onClose();
        else if (event.key === "ArrowDown") step(1);
        else if (event.key === "ArrowUp") step(-1);
        else if (event.key === "Enter" || event.key === " ") run(active);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {menu.title && <div className="context-menu-title">{menu.title}</div>}
      {menu.items.map((item, index) => {
        if (item === "separator") {
          return <div key={`s${index}`} className="context-menu-separator" role="separator" />;
        }
        actionIndex += 1;
        const current = actionIndex;
        return (
          <Pressable
            key={item.label}
            role="menuitem"
            className={`context-menu-item${item.danger ? " danger" : ""}${current === active ? " active" : ""}`}
            disabled={item.disabled}
            tabIndex={-1}
            onPointerEnter={() => !item.disabled && setActive(current)}
            onClick={() => run(current)}
          >
            <span>{item.label}</span>
            {item.hint && <small>{item.hint}</small>}
            {item.shortcut && <small className="context-menu-shortcut">{item.shortcut}</small>}
          </Pressable>
        );
      })}
    </div>,
    document.body,
  );
}
