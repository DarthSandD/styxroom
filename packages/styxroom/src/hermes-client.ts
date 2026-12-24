import {
  AcpResponder,
  type AcpResponderDependencies,
  type AcpClientOptions,
  decideGuardedAcpPermission,
} from "./acp-responder.js";
import { assertRuntimeAccess } from "./responder.js";

export function createHermesResponder(
  { command, cwd, styx, access = "read-only", model, log }: AcpClientOptions,
  dependencies?: AcpResponderDependencies,
): AcpResponder {
  assertRuntimeAccess("hermes", access);
  return new AcpResponder(
    {
      label: "Hermes Agent",
      command,
      cwd,
      styx,
      access,
      args: ["acp"],
      // accept_edits 还会放行临时目录。工作区档始终让 Styx 审核编辑路径。
      sessionMode: access === "full" ? "dont_ask" : "default",
      // Gateway 把选择题也包装成权限请求，allow_once 会替用户选第一项。取消表示跳过。
      decidePermission: (mode, root, tool) =>
        tool.kind === "other" && tool.toolCallId?.startsWith("clarify-")
          ? "cancel"
          : decideGuardedAcpPermission(mode, root, tool),
      auth: {
        hint: "在这台电脑的终端运行 hermes setup 配置模型，再用 hermes acp --check 检查 ACP 依赖",
      },
      ...(model ? { defaultModel: model } : {}),
      ...(log ? { log } : {}),
    },
    dependencies,
  );
}
