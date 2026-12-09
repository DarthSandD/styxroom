import type { ProxyView } from "./update-install.js";
import type { RemoteRoomView } from "./remote-rooms.js";

/** 主进程与 preload 共用的 IPC 通道名和数据形状（preload 只引类型和常量，打包时内联） */
export const IPC = {
  terminalCreate: "styxroom:terminal:create",
  terminalWrite: "styxroom:terminal:write",
  terminalResize: "styxroom:terminal:resize",
  terminalKill: "styxroom:terminal:kill",
  /** 页面刷新后列出这个页面名下还在跑的终端 */
  terminalList: "styxroom:terminal:list",
  /** 接回一个终端，拿到最近的输出用来回放 */
  terminalAttach: "styxroom:terminal:attach",
  terminalData: "styxroom:terminal:data",
  terminalExit: "styxroom:terminal:exit",
  /** 主进程菜单「新建终端」通知页面 */
  terminalNewRequest: "styxroom:terminal:new-request",
  /** 主进程菜单「最大化终端」「切换终端位置」通知页面 */
  terminalLayoutRequest: "styxroom:terminal:layout-request",
  /** 网页把顶栏高度和主题颜色同步给主进程（overlay 配色、红黄绿按钮位置） */
  titlebarAppearance: "styxroom:titlebar:appearance",
  /** 主进程通知页面进出全屏 */
  windowFullscreen: "styxroom:window:fullscreen",
  /** preload 同步问主进程：这个页面能不能拿到桌面端能力（答本机 Styx 的地址，或 null） */
  originQuery: "styxroom:origin:query",
  /** 网页首屏画好了：主进程收起启动加载画面 */
  appReady: "styxroom:app:ready",
  /** 输入框「添加附件」：系统选文件窗口，起始目录是房间工作区 */
  pickFiles: "styxroom:files:pick",
  /** 有没有新版（主进程缓存的检查结果，没有就是 null） */
  updateGet: "styxroom:update:get",
  /** 打开新版的下载地址或发布页：网页只说打开哪个，地址由主进程自己取 */
  updateOpen: "styxroom:update:open",
  /** 「忽略这个版本」 */
  updateDismiss: "styxroom:update:dismiss",
  /** 「下载并更新」：网页只给版本号，要下载什么由主进程从检查结果里挑 */
  updateInstall: "styxroom:update:install",
  /** 「取消」下载（Windows 下载完、Squirrel 在装时不能取消） */
  updateCancel: "styxroom:update:cancel",
  /** 「重启以更新」：先看有没有本机 Agent 在执行任务，有就等人选等它们做完还是立即重启 */
  updateRestart: "styxroom:update:restart",
  /** 取消「等任务做完再重启」 */
  updateCancelRestart: "styxroom:update:cancel-restart",
  /** 网页「检查更新」：马上查一次，结果交给网页自己显示（不弹系统对话框） */
  updateCheckNow: "styxroom:update:check-now",
  /** 主进程查到新版、安装进度变了（或提示该收起）时通知页面 */
  updateChanged: "styxroom:update:changed",
  /** 打开过的别人的服务器 */
  remoteList: "styxroom:remote:list",
  /** 打开（或切到）别人的服务器：网页只给地址，主进程自己校验 */
  remoteOpen: "styxroom:remote:open",
  /** 忘掉一个服务器（关窗口、清掉访客凭证） */
  remoteRemove: "styxroom:remote:remove",
  /**
   * Show someone else's room on the right of the main window (the sidebar stays put), or switch back
   * to a local room (null). When that server has a standalone window open, switch to that window as before
   */
  remoteShow: "styxroom:remote:show",
  /** The position of the block the local page left on its right for someone else's room (see remote-embed.ts' EmbedFrame); send null when it is gone */
  remoteFrame: "styxroom:remote:frame",
  /** Right-click "Open in new window": open in a standalone window (the page embedded in the main window is closed) */
  remoteOpenWindow: "styxroom:remote:open-window",
  /** The other page embedded in the main window tapped "Collapse sidebar": the local page toggles its own sidebar */
  remoteSidebarToggle: "styxroom:remote:sidebar-toggle",
  /** 服务器列表或窗口开关变了 */
  remoteChanged: "styxroom:remote:changed",
  /** 「允许局域网设备访问」开关：读、改（改了会重启内置 Server）、状态变了时推给页面 */
  lanGet: "styxroom:lan:get",
  lanSet: "styxroom:lan:set",
  lanChanged: "styxroom:lan:changed",
  /** 「对外访问地址」（同 styx start --public-url）：改了会交接重启内置 Server */
  lanPublicUrl: "styxroom:lan:public-url",
  /** Windows 上只读检查防火墙有没有拦这个 exe */
  lanFirewall: "styxroom:lan:firewall",
  /** 窗口里的 Styx 是桌面端自己起的还是连上已有的（状态栏写明，免得看到陌生房间不知道为什么） */
  serverInfo: "styxroom:server:info",
  /** 菜单或 styxroom:// 链接让页面弹出「加入别人的房间」/「带 Agent 加入」 */
  joinRequest: "styxroom:join:request",
  /**
   * 主进程要人确认（styxroom:// 链接要不要加入）、要「检查新版本…」时，交给主窗口里的网页用自己的弹窗、
   * 更新卡片显示，不弹系统对话框（见 page-prompts.ts）
   */
  promptRequest: "styxroom:prompt:request",
  /** 网页开始 / 停止接 promptRequest：主进程据此决定交给网页、排队，还是退回系统对话框 */
  promptListen: "styxroom:prompt:listen",
  /** 网页的回答 */
  promptAnswer: "styxroom:prompt:answer",
} as const;

/** 确认弹窗的文案：主进程按中英文各给一份，网页按自己的界面语言挑（网页可以和系统语言不一样） */
export type PromptTexts = {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
};

/**
 * 主进程交给网页的请求。confirm：二次确认（网页用 confirmAction）；
 * update-check：菜单「检查新版本…」，网页走状态栏「检查更新」同一套（右下角提示、更新弹窗和卡片）
 */
export type PagePrompt =
  | { id: number; kind: "confirm"; texts: { zh: PromptTexts; en: PromptTexts } }
  | { id: number; kind: "update-check" };

/**
 * 网页的回答：confirmed / canceled 是确认弹窗点了哪个；started 是已经开始检查更新；
 * unsupported 是网页不认这种请求，主进程退回系统对话框
 */
export type PagePromptResult = "confirmed" | "canceled" | "started" | "unsupported";
export const PAGE_PROMPT_RESULTS: readonly PagePromptResult[] = [
  "confirmed",
  "canceled",
  "started",
  "unsupported",
];

/**
 * 窗口连的本机 Styx 是哪来的。
 * owned：桌面端自己起的，用 dataDir 里的数据；devFallback 表示本来该连开发版（pnpm dev），
 *   等了 waitedMs 没等到，才换了个端口自己起；
 * connected：连上本机已经在跑的（dev：pnpm dev 起的；state / port：styx start 或别的桌面端起的）。
 */
export type ServerInfo =
  | {
      kind: "owned";
      /** 主目录写成 ~ */
      dataDir: string;
      port: number;
      devFallback?: { port: number; repo?: string; waitedMs: number };
    }
  | { kind: "connected"; origin: string; via: "state" | "port" | "dev"; repo?: string };

export type RemoteServerView = {
  origin: string;
  host: string;
  url: string;
  lastOpenedAt: string;
  /** The other side's page is open right now (a standalone window, or embedded in the main window): the rooms are freshly reported, not last recorded */
  open: boolean;
  /** A standalone window is open (the small dot on the sidebar tag only marks this). Always included: old desktop versions lack this field, and the web page treats open as a window */
  window: boolean;
  /** Currently shown on the right of the main window */
  shown?: boolean;
  /** When shown on the right of the main window, which room is displayed (from the other page's URL; absent when sitting on the login page or similar) */
  shownRoom?: string;
  /** 对方 Styx 的名字（对方页面汇报的）；没有就只显示地址 */
  name?: string;
  /** 对方页面上次汇报的房间（你去过的、有访客身份的）：窗口没开时是上次的 */
  rooms: RemoteRoomView[];
  /** 上次汇报的时间；窗口没开着时侧栏标出这是什么时候的数 */
  reportedAt?: string;
};

export type JoinRequest =
  { kind: "room" } | { kind: "agent"; server: string; roomId: string; name: string; token: string };

/**
 * 网页「检查更新」的结果：available=有新版（详情照常从 updateChanged 推过去）；latest=已是最新；
 * failed=没查成（断网、GitHub 限流）；disabled=这个版本不检查更新（开发版）
 */
export type UpdateCheckNowResult = {
  status: "available" | "latest" | "failed" | "disabled";
  currentVersion: string;
  /** 没查成时走的是哪种代理（地址已打码） */
  proxy?: ProxyView;
  /** 没查成是因为被 GitHub 限流（改从网页查也没查到） */
  reason?: "rate-limited";
  /** 被限流时几点以后能再查（本机时间，毫秒）；GitHub 没给就没有 */
  retryAt?: number;
};

/** 交给网页的等待状态：waiting=等这些 Agent 做完就重启；timeout=等到上限还没做完，等人再决定 */
export type RestartWait =
  { phase: "waiting"; agents: string[] } | { phase: "timeout"; agents: string[] };

/**
 * 网页「重启以更新」带的选择：check=先看有没有 Agent 在忙（没有就直接重启）；
 * wait=等它们做完再重启（超时后再选一次就是再等一轮）；now=立即重启，中断正在执行的任务
 */
export type RestartChoice = "check" | "wait" | "now";
export const RESTART_CHOICES: readonly RestartChoice[] = ["check", "wait", "now"];

export type RestartResult =
  | { status: "restarting" }
  /** 有 Agent 在忙，没有重启：等人选 wait 或 now */
  | { status: "busy"; agents: string[] }
  | { status: "waiting"; agents: string[] }
  /** 新版本还没准备好（或已经作废），没有可重启的 */
  | { status: "unavailable" };

/** 网页点新版提示里的哪个按钮 */
export type UpdateOpenTarget = "download" | "release";
export const UPDATE_OPEN_TARGETS: readonly UpdateOpenTarget[] = ["download", "release"];

export type TerminalCreateRequest = {
  /** 房间工作区目录；没有或不存在时用用户主目录。允许 ~ 开头 */
  cwd?: string | null;
  cols?: number;
  rows?: number;
};

export type TerminalCreateResult = {
  id: string;
  shell: string;
  cwd: string;
};

export type TerminalExitEvent = { id: string; exitCode: number; signal?: number };

export type TerminalSessionInfo = { id: string; shell: string; cwd: string };

export type TerminalAttachResult = TerminalSessionInfo & {
  /** 最近的输出（最多 REPLAY_BUFFER_CHARS 个字符），接回时先写进终端 */
  replay: string;
};

/** 菜单发给页面的布局操作 */
export type TerminalLayoutAction = "maximize" | "position";
export const TERMINAL_LAYOUT_ACTIONS: readonly TerminalLayoutAction[] = ["maximize", "position"];
