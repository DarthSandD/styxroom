// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PluginClientError } from "@styxroom/protocol";
import { TestingPanel } from "./testing-plugin";

const api = vi.hoisted(() => ({
  events: {
    on: vi.fn(() => () => {}),
    subscribe: vi
      .fn<(listener: (change: { type: "resync" }) => void) => Promise<() => void>>()
      .mockResolvedValue(() => {}),
  },
  context: { get: vi.fn() },
  room: { members: vi.fn() },
  records: { list: vi.fn(), history: vi.fn(), get: vi.fn() },
  actions: { run: vi.fn() },
}));
vi.mock("@styxroom/protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@styxroom/protocol")>()),
  createPluginClient: () => api,
}));
const issue = {
  id: "1234-issue",
  data: { title: "Example", status: "review", assignee: "a" },
  version: 2,
  actor: { name: "Admin" },
  action: "fix",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
async function renderPanel(operations: string[]) {
  api.context.get.mockResolvedValue({
    roomId: "r",
    theme: "light",
    locale: "zh-CN",
    viewer: "owner",
    memberId: "a",
    operations,
  });
  api.room.members.mockResolvedValue([{ id: "a", name: "Lee", status: "online", type: "human" }]);
  api.records.get.mockResolvedValue({ record: issue });
  api.records.history.mockResolvedValue({ records: [issue], nextCursor: null });
  api.records.list.mockImplementation(async ({ resource }) => ({
    records: resource === "issues" ? [issue] : [],
    nextCursor: null,
  }));
  render(<TestingPanel />);
  await screen.findByText("Example");
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it.each(["登记问题", "编辑"])("restores the %s button after Escape and Cancel", async (label) => {
  await renderPanel(["read", "create", "update"]);
  if (label === "编辑") fireEvent.click(screen.getByText("Example"));
  const trigger = () => screen.getByRole("button", { name: label });
  for (const escape of [true, false]) {
    fireEvent.click(trigger());
    const field = screen.getByRole("textbox", { name: "问题标题" });
    expect(document.activeElement).toBe(field);
    if (escape) fireEvent.keyDown(field, { key: "Escape" });
    else {
      const cancel = screen.getByRole("button", { name: "取消" });
      cancel.focus();
      fireEvent.click(cancel);
    }
    expect(document.activeElement).toBe(trigger());
  }
});
it.each([true, false])(
  "dismisses on blur only within a frame (embedded=%s) without refocusing",
  async (embedded) => {
    if (embedded) vi.stubGlobal("parent", {});
    await renderPanel(["read"]);
    const filter = screen.getByRole("combobox", { name: /状态/ });
    fireEvent.click(filter);
    expect(screen.getByRole("listbox")).toBeTruthy();
    const active = document.activeElement;
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(screen.queryByRole("listbox") === null).toBe(embedded);
    expect(document.activeElement).toBe(active);
  },
);
it("renders authorized records but no write controls for a viewer", async () => {
  await renderPanel(["read"]);
  expect(screen.getByText("只读")).toBeTruthy();
  fireEvent.click(screen.getByText("Example"));
  await screen.findByText("处理记录");
  expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  expect(screen.queryByRole("button", { name: "退回" })).toBeNull();
  expect(screen.queryByRole("button", { name: "删除问题" })).toBeNull();
  expect(api.actions.run).not.toHaveBeenCalled();
});
it("requires a reason, preserves it on disconnect, and retries with the same id", async () => {
  await renderPanel(["read", "update"]);
  fireEvent.click(screen.getByText("Example"));
  const send = () => fireEvent.click(screen.getByRole("button", { name: "退回" }));
  send();
  const note = screen.getByRole("textbox", { name: "处理说明" });
  expect(document.activeElement).toBe(note);
  expect(note.getAttribute("aria-invalid")).toBe("true");
  expect(api.actions.run).not.toHaveBeenCalled();
  fireEvent.change(note, { target: { value: "Still broken" } });
  api.actions.run
    .mockRejectedValueOnce(new PluginClientError("DISCONNECTED", "Lost"))
    .mockResolvedValueOnce({
      record: { ...issue, version: 3, data: { ...issue.data, status: "returned" } },
    });
  send();
  await screen.findByText("连接中断，请重试。");
  expect((note as HTMLTextAreaElement).value).toBe("Still broken");
  send();
  await screen.findByRole("button", { name: "提交回归" });
  expect(api.actions.run.mock.calls[0]![0]).toMatchObject({
    id: issue.id,
    action: "return",
    expectedVersion: 2,
    note: "Still broken",
    clientMessageId: expect.any(String),
  });
  expect(api.actions.run.mock.calls[1]).toEqual(api.actions.run.mock.calls[0]);
});
it("refreshes on reconnect but preserves a conflicting edit without allowing a stale write", async () => {
  await renderPanel(["read", "update"]);
  fireEvent.click(screen.getByText("Example"));
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  const field = screen.getByRole("textbox", { name: "问题标题" }) as HTMLInputElement;
  fireEvent.change(field, { target: { value: "My draft" } });
  api.records.get.mockResolvedValue({ record: { ...issue, version: 3 } });
  const notify = api.events.subscribe.mock.calls[0]![0];
  act(() => notify({ type: "resync" }));
  await waitFor(() =>
    expect(screen.getByText("其他成员已修改，请取消后核对最新版本。")).toBeTruthy(),
  );
  expect(field.value).toBe("My draft");
  expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
  expect(api.actions.run).not.toHaveBeenCalled();
});
