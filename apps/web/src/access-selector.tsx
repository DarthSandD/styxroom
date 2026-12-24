import { supportsReadOnlyAccess } from "@styxroom/protocol";
import { t } from "./i18n";
import { agentAccessOptions, type AgentAccessMode } from "./agent-setup";
import { noSandboxNote, workspaceLacksSandbox } from "./member-sandbox";
import { moveRadioSelection } from "./ui-utils";
import { Pressable } from "./pressable";

/**
 * 只读 / 工作区 / 完全访问三档单选：「接入 Agent」第 2 步和 Agent 设置里共用，
 * 文案、顺序、「推荐」都来自 agentAccessOptions，两处保持一致
 */
export function AccessSelector({
  value,
  onChange,
  provider,
  hostPlatform,
  labelledBy,
  disabled = false,
  className,
}: {
  value: AgentAccessMode;
  onChange: (access: AgentAccessMode) => void;
  provider: string;
  /** Agent 跑在 Server 所在电脑上，按它的平台说明（不看浏览器平台） */
  hostPlatform: string | undefined;
  labelledBy: string;
  disabled?: boolean;
  className?: string;
}) {
  const writableOnly = !supportsReadOnlyAccess(provider);
  const options = writableOnly
    ? agentAccessOptions.filter((item) => item.id !== "read-only")
    : agentAccessOptions;
  const focusIndex = Math.max(
    0,
    options.findIndex((item) => item.id === value),
  );
  return (
    <div
      className={className ? `access-selector ${className}` : "access-selector"}
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-disabled={disabled || undefined}
      onKeyDown={(event) => {
        if (disabled) return;
        moveRadioSelection(event, focusIndex, (index) => onChange(options[index]!.id));
      }}
    >
      {options.map((option, index) => (
        <Pressable
          role="radio"
          aria-checked={value === option.id}
          tabIndex={index === focusIndex ? 0 : -1}
          className={`${option.id} ${value === option.id ? "active" : ""}`}
          disabled={disabled}
          // 只选中，不自动跳步、不自动保存
          onClick={() => onChange(option.id)}
          key={option.id}
        >
          <span className="access-indicator" aria-hidden="true">
            <i />
          </span>
          <strong>{option.label}</strong>
          <small>
            {writableOnly && option.id === "workspace"
              ? t("可直接编辑工作区，终端命令不受工作目录限制。运行时也可能允许写入临时目录。")
              : option.description}
          </small>
          {workspaceLacksSandbox(provider, option.id, hostPlatform) && (
            <small className="access-platform-note">{noSandboxNote()}</small>
          )}
        </Pressable>
      ))}
    </div>
  );
}
