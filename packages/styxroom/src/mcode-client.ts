import {
  AcpResponder,
  type AcpResponderDependencies,
  type AcpClientOptions,
  isMcpHiveTool,
  decideGuardedAcpPermission,
} from "./acp-responder.js";
import { assertRuntimeAccess } from "./responder.js";

// mcode 0.8.4 的 session mode 只有 default / plan。真正的工具权限是进程级的
// permissionMode，必须在新建和恢复会话后确认，不能沿用本机的 Auto 或 Full access。
export function createMcodeResponder(
  { command, cwd, styx, access = "read-only", model, log }: AcpClientOptions,
  dependencies?: AcpResponderDependencies,
): AcpResponder {
  assertRuntimeAccess("mcode", access);
  return new AcpResponder(
    {
      label: "MiniMax Code",
      command,
      cwd,
      styx,
      access,
      args: ["acp"],
      permissionConfig: {
        id: "permissionMode",
        value: access === "full" ? "bypassPermissions" : "default",
      },
      isHiveTool: (tool) => (!tool.kind || tool.kind === "other") && isMcpHiveTool(tool),
      decidePermission: decideGuardedAcpPermission,
      auth: { hint: "在这台电脑的终端运行 mcode login 登录 MiniMax Code，然后再 @ 它" },
      ...(model ? { defaultModel: model } : {}),
      ...(log ? { log } : {}),
    },
    dependencies,
  );
}
