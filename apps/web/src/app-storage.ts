import { localized, t } from "./i18n";

export const storedUsernameKey = "styxroom.username";
export const storedRoomKey = "styxroom.room";
export const storedSendShortcutKey = "styxroom.send-shortcut";
export const storedAutoSaveDraftKey = "styxroom.auto-save-draft";
export const storedRichComposerKey = "styxroom.rich-composer";
export const storedTimeFormatKey = "styxroom.time-format";
export const storedMessageNotificationsKey = "styxroom.notify-messages";
export const storedNotificationPromptDismissedKey = "styxroom.notify-prompt-dismissed";
export const storedNotificationSoundKey = "styxroom.notification-sound";
export const storedPresenceNotificationsKey = "styxroom.notify-agent-presence";
export const storedThemeKey = "styxroom.theme";
export const storedDensityKey = "styxroom.density";
export const storedThreadWidthKey = "styxroom.thread-width";
export const storedMessageSizeKey = "styxroom.message-size";
export const storedMembersCollapsedKey = "styxroom.members-collapsed";
export const storedRoomsCollapsedKey = "styxroom.rooms-collapsed";
/** 侧栏里折叠起来的房间分组（飞书等），JSON 数组 */
export const storedRoomGroupsCollapsedKey = "styxroom.room-groups-collapsed";
/** 侧栏「别人的服务器」里折叠起来的服务器，JSON 数组（存的是 origin） */
export const storedRemoteGroupsCollapsedKey = "styxroom.remote-groups-collapsed";
export const storedReduceMotionKey = "styxroom.reduce-motion";
export const storedAttentionDeliveryKey = "styxroom.attention-delivery";
export const storedAttentionSoundKey = "styxroom.attention-sound";
export const storedAttentionGroupKey = "styxroom.attention-group";
export const storedAttentionAgentKey = "styxroom.attention-agent";
/** 窗口底部的状态栏：默认显示，可在「外观」或状态栏自己的菜单里关掉 */
export const storedStatusBarKey = "styxroom.status-bar";
/** 看邮件全文时自动加载信里的远程图片：默认开，可在「聊天与输入」里关掉（发件人可能伪造的信不管开关都不自动加载） */
export const storedMailRemoteImagesKey = "styxroom.mail-remote-images";
export type MessageNotificationMode = "off" | "mentions" | "all";
export type SendShortcut = "modifier-enter" | "enter";
export type SettingsTab =
  "chat" | "notifications" | "appearance" | "computer" | "devices" | "runtimes" | "plugins";
export type TimeFormat = "system" | "24h" | "12h";
export type ThemePreference = "system" | "dark" | "light";
export type InterfaceDensity = "comfortable" | "compact";

/** 消息区宽度：标准约 768px、宽约 1040px（默认）、铺满随窗口（上限约 1600px） */
export type ThreadWidth = "standard" | "wide" | "full";

export type MessageSize = "small" | "standard" | "large";
export type MobilePanel = "members" | "rooms";
/** plugins 只在当前房间有可用插件面板时出现 */
export type SidePanelTab = "members" | "whiteboard" | "plugins" | "pinned";
export const sidePanelTabs: SidePanelTab[] = ["members", "whiteboard"];
export const messageNotificationModes = ["off", "mentions", "all"] as const;

export const messageNotificationOptions: Array<{
  id: MessageNotificationMode;
  label: string;
  description: string;
}> = localized(() => [
  { id: "off", label: t("关闭通知"), description: t("不弹系统通知，提示音不受影响") },
  { id: "mentions", label: t("@ 我时通知"), description: t("只有消息里提到我才提醒") },
  { id: "all", label: t("当前房间任意消息"), description: t("所在房间的每条新消息都提醒") },
]);

export const settingsTabs: Array<{ id: SettingsTab; label: string; description: string }> =
  localized(() => [
    { id: "chat", label: t("聊天与输入"), description: t("发送、草稿与时间") },
    { id: "notifications", label: t("通知"), description: t("提及、声音与状态") },
    { id: "appearance", label: t("外观"), description: t("语言、主题、密度与字号") },
    {
      id: "computer",
      label: t("这台电脑"),
      description: t("本机 Agent、网络代理、熄屏后保持在线"),
    },
    { id: "devices", label: t("设备"), description: t("扫码或密码、已登录的设备") },
    { id: "runtimes", label: t("Agent 运行时"), description: t("CLI 升级与配置") },
    { id: "plugins", label: t("插件"), description: t("面板、/ 命令与 MCP 工具") },
  ]);

export function storedSendShortcut(): SendShortcut {
  return localStorage.getItem(storedSendShortcutKey) === "enter" ? "enter" : "modifier-enter";
}

export function storedBoolean(key: string, fallback: boolean): boolean {
  const value = localStorage.getItem(key);
  return value === null ? fallback : value === "true";
}

export function storedChoice<T extends string>(key: string, choices: readonly T[], fallback: T): T {
  const value = localStorage.getItem(key);
  return choices.includes(value as T) ? (value as T) : fallback;
}

export function storedMessageNotificationMode(): MessageNotificationMode {
  return storedChoice(storedMessageNotificationsKey, messageNotificationModes, "mentions");
}

export function draftStorageKey(username: string, roomId: string): string {
  return `styxroom.draft.${username.toLocaleLowerCase()}.${roomId}`;
}

export function readSeqStorageKey(roomId: string): string {
  return `styxroom.read-seq.${roomId}`;
}
