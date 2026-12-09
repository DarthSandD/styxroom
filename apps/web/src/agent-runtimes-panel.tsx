import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { AgentCliTool } from "@styxroom/protocol";
import { t } from "./i18n";
import type { AgentCliWithAgents, LocalAgentsState } from "./local-agents";
import { AgentClisGroup, CliSummary } from "./agent-clis";
import { RuntimeConfigPanel, type RuntimeConfigSection } from "./runtime-config-panel";
import { hasRuntimeConfig, isBuiltinRuntime } from "./runtime-credentials";
import { Button } from "./button";
import { Icon } from "./app-icons";

/**
 * 设置里的「Agent 运行时」：管理这台电脑上各 Agent CLI 的设置，只给本机房主（调用方按 local.mode 判断）。
 * Made of several independent blocks, each fetching its own data and reporting its own errors; to
 * add a new block, add one item to blocks. Tapping a CLI's "Config" opens its config detail (filling
 * the whole right block, with a back button); the list stays mounted behind it, so detection results,
 * in-progress installs and scroll position are all still there on return.
 */

type Focus = {
  tool: AgentCliTool | undefined;
  /** Increments once per return from a config detail: card states like "not configured yet" are re-read */
  revision: number;
  openConfig: (info: AgentCliWithAgents, section?: RuntimeConfigSection) => void;
};

type RuntimeBlock = {
  id: string;
  render: (local: LocalAgentsState, focus: Focus, openHub?: () => void) => ReactNode;
};

const blocks: RuntimeBlock[] = [
  {
    id: "hub",
    // MCP 与技能有自己的大面板，这里只留入口
    render: (_local, _focus, openHub) =>
      openHub && (
        <div className="agent-runtime-hub">
          <div>
            <h4>{t("MCP 与技能")}</h4>
            <p>{t("给各 CLI 装 MCP、管理技能，在单独的大面板里做。")}</p>
          </div>
          <Button variant="primary" onClick={openHub}>
            {t("打开 MCP 与技能管理")}
          </Button>
        </div>
      ),
  },
  {
    id: "clis",
    render: (local, focus) => (
      <AgentClisGroup
        api={local}
        focusTool={focus.tool}
        revision={focus.revision}
        onOpenConfig={focus.openConfig}
      />
    ),
  },
];

type Detail = { info: AgentCliWithAgents; section?: RuntimeConfigSection; key: number };

/** focusTool: when jumping here from elsewhere (e.g. the agent-setup dialog), go straight into that CLI's config (one that cannot be configured is scrolled to and highlighted instead) */
export function AgentRuntimesPanel({
  local,
  focusTool,
  openHub,
}: {
  local: LocalAgentsState;
  focusTool?: AgentCliTool | undefined;
  /** 打开「MCP 与技能」大面板 */
  openHub?: () => void;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [revision, setRevision] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  /** Where the list was scrolled to before entering a detail: return to the same place, with focus back on that card's "Config" */
  const listScroll = useRef(0);
  const returnTo = useRef<AgentCliTool>(undefined);
  const scroller = () =>
    sectionRef.current?.closest<HTMLElement>(".settings-dialog-content") ?? undefined;

  const openConfig = (info: AgentCliWithAgents, section?: RuntimeConfigSection) => {
    if (!hasRuntimeConfig(info.tool)) return;
    listScroll.current = scroller()?.scrollTop ?? 0;
    setDetail((current) => ({
      info,
      ...(section ? { section } : {}),
      key: (current?.key ?? 0) + 1,
    }));
  };
  const back = () => {
    returnTo.current = detail?.info.tool;
    setDetail(undefined);
    setRevision((count) => count + 1);
  };

  const detailKey = detail?.key;
  useLayoutEffect(() => {
    const box = scroller();
    if (detailKey !== undefined) {
      if (box) box.scrollTop = 0;
      backRef.current?.focus({ preventScroll: true });
      return;
    }
    const tool = returnTo.current;
    if (!tool) return;
    returnTo.current = undefined;
    if (box) box.scrollTop = listScroll.current;
    document
      .querySelector<HTMLButtonElement>(`#agent-cli-${tool} .agent-cli-configure`)
      ?.focus({ preventScroll: true });
  }, [detailKey]);

  const focus: Focus = { tool: focusTool, revision, openConfig };
  return (
    <section
      ref={sectionRef}
      id="settings-panel-runtimes"
      role="tabpanel"
      aria-label={t("Agent 运行时")}
    >
      {/* The list stays mounted: in-progress installs keep polling, so no re-detection is needed on return */}
      <div hidden={detail !== undefined}>
        <div className="settings-panel-heading">
          <h3>{t("Agent 运行时")}</h3>
          <p>
            {t(
              "这台电脑上 Claude Code、Codex 等 CLI 自己的设置，对用它们的所有 Agent 和终端里的 CLI 都生效。只有在运行 Styx Server 的这台电脑上打开网页时才能看到。",
            )}
          </p>
        </div>
        <div className="agent-runtime-blocks">
          {blocks.map((block) => (
            <div key={block.id} className="agent-runtime-block">
              {block.render(local, focus, openHub)}
            </div>
          ))}
        </div>
      </div>
      {detail && hasRuntimeConfig(detail.info.tool) && (
        <div className="runtime-detail" key={detail.key}>
          <Button
            ref={backRef}
            size="sm"
            variant="ghost"
            className="runtime-detail-back"
            onClick={back}
          >
            <Icon name="arrow-left" size={16} />
            {t("Agent 运行时")}
          </Button>
          <header className="runtime-detail-head">
            <div className="runtime-detail-title">
              <h3>{detail.info.name}</h3>
              <CliSummary info={detail.info} />
            </div>
            <p className="runtime-detail-scope">
              {isBuiltinRuntime(detail.info.tool)
                ? t("只给 Styx 内置的 Bee 用，配置在 {0}，和终端里的 CLI 无关。", {
                    0: "~/.styxroom/bee",
                  })
                : t(
                    "改的是这台电脑上 {0} 的全局配置，终端里的 {0} 和用它的所有 Agent 一起变；写入前原文件都会先备份。",
                    { 0: detail.info.name },
                  )}
            </p>
          </header>
          <RuntimeConfigPanel
            api={local}
            provider={detail.info.tool}
            {...(detail.section ? { initialSection: detail.section } : {})}
          />
        </div>
      )}
    </section>
  );
}
