/** Official testing panel. This module runs only in its own sandbox. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  createPluginClient,
  PluginClientError,
  type PluginContext,
  type PluginMember,
  type PluginRecord,
  type PluginWrite,
  type PluginPage,
} from "@styxroom/protocol";
import { Button } from "./button";
import { Pressable } from "./pressable";
import { Select } from "./select";
import { Input, TextArea } from "./input";
import { ControlRow } from "./control-row";
import { confirmAction } from "./confirm-dialog";
import { createClientMessageId } from "./client-id";
import { returnFocus, useReturnFocusOnClose } from "./focus-return";
import { setLocalePreference, t } from "./i18n";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/controls.css";
import "./styles/button.css";
import "./styles/tooltip.css";
import "./styles/confirm-dialog.css";
import "./styles/testing-plugin.css";

const styx = createPluginClient();
const resource = "issues";
const statusNames = () => ({
  open: t("待修复"),
  review: t("待回归"),
  returned: t("已退回"),
  closed: t("已关闭"),
});
const actions = () => ({
  report: t("登记问题"),
  edit: t("编辑"),
  fix: t("提交回归"),
  return: t("退回"),
  pass: t("通过并关闭"),
  reopen: t("重新打开"),
});
const named = (table: Record<string, string>, key: string) => table[key] ?? key;
const options = (table: Record<string, string>) =>
  Object.entries(table).map(([value, label]) => ({ value, label }));
const idOf = (item: PluginRecord) => item.id.slice(0, 6).toUpperCase();
function message(error: unknown) {
  if (error instanceof PluginClientError) {
    switch (error.code) {
      case "CONFLICT":
        return t("别人已改过这条问题。请核对最新记录，再重新编辑。");
      case "BAD_PARAMS":
        return t("请检查必填项、负责人和标签。");
      case "PERMISSION_DENIED":
        return t("没有操作权限，请联系房主。");
      case "LIMIT_EXCEEDED":
        return t("已达到插件容量限制。");
      case "NOT_FOUND":
        return t("问题已删除。");
    }
  }
  return t("连接中断，请重试。");
}

function Status({ issue }: { issue: PluginRecord }) {
  const state = String(issue.data.status);
  return <span className={"issue-status " + state}>{named(statusNames(), state)}</span>;
}
type Draft = {
  title: string;
  description: string;
  assignee: string;
  labels: string[];
  base?: PluginRecord;
};
function draftOf(base?: PluginRecord): Draft {
  return {
    title: String(base?.data.title ?? ""),
    description: String(base?.data.description ?? ""),
    assignee: String(base?.data.assignee ?? ""),
    labels: Array.isArray(base?.data.labels) ? base.data.labels : [],
    base,
  };
}
function choices(members: PluginMember[]) {
  const states = { busy: t("忙碌"), offline: t("离线"), online: t("在线") };
  return members.map((m) => ({
    value: m.id,
    label: m.name,
    description: (m.type === "agent" ? "Agent · " : "") + states[m.status],
  }));
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="issue-field" role="group" aria-label={label}>
      <span>{label}</span>
      {children}
    </div>
  );
}
const firstPage: PluginPage = { records: [], nextCursor: null };
function usePages(
  load: (cursor?: number) => Promise<PluginPage>,
  key: string,
  epoch: number,
  onError: (error: unknown) => void,
) {
  const [page, setPage] = useState(firstPage);
  const [size, setSize] = useState({ key, count: 1 });
  const count = size.key === key ? size.count : 1;
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let stopped = false;
    setLoading(true);
    async function read() {
      const records = new Map<string, PluginRecord>();
      let nextCursor: number | null = null;
      for (let i = 0; i < count; i++) {
        const next: PluginPage = await load(nextCursor ?? undefined);
        if (stopped) return;
        for (const item of next.records) records.set(item.id + "/" + item.version, item);
        nextCursor = next.nextCursor;
        if (!nextCursor) break;
      }
      setPage({ records: [...records.values()], nextCursor });
    }
    void read()
      .catch((error) => {
        if (!stopped) onError(error);
      })
      .finally(() => {
        if (!stopped) setLoading(false);
      });
    return () => {
      stopped = true;
    };
  }, [key, epoch, count]);
  return {
    ...page,
    loading,
    more: page.nextCursor ? (
      <Button
        size="sm"
        variant="ghost"
        loading={loading}
        onClick={() => setSize({ key, count: count + 1 })}
      >
        {t("加载更多")}
      </Button>
    ) : null,
  };
}

function History({
  id,
  epoch,
  onError,
}: {
  id: string;
  epoch: number;
  onError: (error: unknown) => void;
}) {
  const page = usePages(
    (cursor) => styx.records.history({ resource, id, cursor }),
    id,
    epoch,
    onError,
  );
  return (
    <section aria-label={t("处理记录")}>
      <h3>{t("处理记录")}</h3>
      <ol className="issue-history">
        {page.records.map((r) => (
          <li key={r.version}>
            <div>
              <strong>{r.actor.name}</strong> {named(actions(), r.action)}
            </div>
            {r.note && <p>{r.note}</p>}
            <small>
              v{r.version} ·{" "}
              {new Date(r.updatedAt).toLocaleString(document.documentElement.lang, {
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </small>
          </li>
        ))}
      </ol>
      {page.more}
    </section>
  );
}

export function TestingPanel() {
  const [context, setContext] = useState<PluginContext>();
  const [epoch, refresh] = useState(0);
  const [members, setMembers] = useState<PluginMember[]>([]);
  const [labels, setLabels] = useState<PluginRecord[]>([]);
  const [selected, select] = useState<PluginRecord>();
  const [draft, setDraft] = useState<Draft>();
  const [newLabel, setNewLabel] = useState("");
  const [note, setNote] = useState("");
  const [filter, setFilter] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState<"title" | "note" | "label">();
  const [stale, setStale] = useState(false);
  const [submitted, setSubmitted] = useState<PluginRecord>();
  const attempted = useRef<{ key: string; id: string } | undefined>(undefined);
  const titleRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const reportRef = useRef<HTMLButtonElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const openedFrom = useReturnFocusOnClose(!!draft, (key) =>
    key === "edit" ? editRef.current : reportRef.current,
  );
  const rights = context?.operations ?? [];
  const create = rights.includes("create");
  const edit = rights.includes("update");
  const retry = () => {
    setError("");
    refresh((n) => n + 1);
  };
  const report = (reason: unknown) => setError(message(reason));
  useEffect(() => {
    function apply(next: PluginContext) {
      document.documentElement.dataset.theme = next.theme;
      setLocalePreference(next.locale === "en" ? "en" : "zh-CN");
      setContext(next);
    }
    const stop = styx.events.on("context", apply);
    void styx.context.get().then(apply, report);
    let disposed = false;
    let timer: number | undefined;
    let off: (() => void) | undefined;
    void styx.events
      .subscribe((change) => {
        if (change.type === "resync") retry();
        else
          timer ??= window.setTimeout(() => {
            timer = undefined;
            refresh((n) => n + 1);
          }, 100);
      })
      .then((unsubscribe) => {
        if (disposed) unsubscribe();
        else off = unsubscribe;
      }, report);
    return () => {
      stop();
      disposed = true;
      window.clearTimeout(timer);
      off?.();
    };
  }, []);
  useEffect(() => {
    const open = (args: string) => {
      if (!create) {
        setError(t("没有操作权限，请联系房主。"));
        return;
      }
      if (!busy && !draft) {
        startReport(args);
      }
    };
    if (context && pendingCommand !== undefined) {
      open(pendingCommand);
      pendingCommand = undefined;
    }
    commandHandler = context ? open : undefined;
    return () => {
      commandHandler = undefined;
    };
  }, [context, create, draft, busy]);
  useEffect(() => {
    if (draft) titleRef.current?.focus();
  }, [!!draft]);
  useEffect(() => {
    let stopped = false;
    void styx.room.members().then(
      (people) => {
        if (!stopped) setMembers(people);
      },
      (e) => {
        if (!stopped) report(e);
      },
    );
    return () => {
      stopped = true;
    };
  }, [context, epoch]);
  useEffect(() => {
    let stopped = false;
    async function fetchOptions() {
      let cursor: number | null = null;
      const tags = new Map<string, PluginRecord>();
      do {
        const next: PluginPage = await styx.records.list({
          resource: "labels",
          cursor: cursor ?? undefined,
          limit: 50,
        });
        if (stopped) return;
        for (const tag of next.records) tags.set(tag.id, tag);
        cursor = next.nextCursor;
      } while (cursor);
      setLabels([...tags.values()]);
    }
    void fetchOptions().catch((e) => {
      if (!stopped) report(e);
    });
    return () => {
      stopped = true;
    };
  }, [epoch]);
  const query = Object.fromEntries(Object.entries(filter).filter(([, v]) => v));
  const issues = usePages(
    (cursor) => styx.records.list({ resource, filter: query, cursor }),
    JSON.stringify(query),
    epoch,
    report,
  );
  const memberOptions = choices(members);
  const labelOptions = labels.map((label) => ({ value: label.id, label: String(label.data.name) }));
  const memberName = (r: PluginRecord) =>
    r.data.assignee
      ? (members.find((m) => m.id === r.data.assignee)?.name ?? t("已离开"))
      : t("未指派");
  const tagList = (ids: string[]) => labelOptions.filter((option) => ids.includes(option.value));
  const activeId = selected?.id;
  useEffect(() => {
    if (!activeId) return;
    let stopped = false;
    void styx.records.get({ resource, id: activeId }).then(
      ({ record }) => {
        if (stopped) return;
        if (draft?.base && draft.base.version !== record.version) setStale(true);
        setSubmitted((prev) => (prev?.id === record.id ? prev : undefined));
        select((prev) =>
          prev && prev.id === record.id && record.version > prev.version ? record : prev,
        );
      },
      (reason) => {
        if (!stopped) report(reason);
      },
    );
    return () => {
      stopped = true;
    };
  }, [activeId, epoch, !!draft]);
  function reset() {
    setDraft(undefined);
    setStale(false);
    setInvalid(undefined);
    setNewLabel("");
    setNote("");
    setSubmitted(undefined);
    setError("");
  }
  function startReport(title = "") {
    origin.current = null;
    openedFrom("report");
    select(undefined);
    reset();
    setDraft({ ...draftOf(), title: title.slice(0, 160) });
  }
  function back() {
    if (busy) return;
    if (!draft) {
      select(undefined);
      requestAnimationFrame(() =>
        returnFocus(origin.current?.isConnected ? origin.current : reportRef.current),
      );
    }
    reset();
  }
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        (draft || selected) &&
        !document.querySelector('[role="alertdialog"],.select-panel')
      )
        back();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  });
  async function run(request: Omit<PluginWrite, "clientMessageId">) {
    if (busy) return;
    const key = JSON.stringify(request);
    const id = attempted.current?.key === key ? attempted.current.id : createClientMessageId();
    attempted.current = { key, id };
    setInvalid(undefined);
    setBusy(true);
    setError("");
    try {
      const { record } = await styx.actions.run({ ...request, clientMessageId: id });
      attempted.current = undefined;
      if (request.resource === "labels") {
        setNewLabel("");
        setDraft((previous) =>
          previous ? { ...previous, labels: [...previous.labels, record.id] } : previous,
        );
      } else {
        reset();
        select(record.operation === "delete" ? undefined : record);
      }
      refresh((n) => n + 1);
    } catch (reason) {
      report(reason);
      if (reason instanceof PluginClientError && reason.code === "CONFLICT") {
        setStale(true);
        refresh((n) => n + 1);
      }
    } finally {
      setBusy(false);
    }
  }
  function transition(action: string) {
    if (!selected) return;
    if (["return", "fix", "reopen"].includes(action) && !note.trim()) {
      setInvalid("note");
      noteRef.current?.focus();
      return;
    }
    void run({
      resource,
      action,
      id: selected.id,
      expectedVersion: selected.version,
      ...(note.trim() ? { note: note.trim() } : {}),
    });
  }
  const state = selected?.data.status;
  const noteConflict = !!submitted && submitted.version !== selected?.version;
  const active = !!(selected || draft);
  const filterBy = (key: string, label: string, values: { value: string; label: string }[]) => (
    <Select
      appearance="chip"
      aria-label={label}
      value={filter[key] ?? ""}
      onChange={(value) => setFilter({ ...filter, [key]: value })}
      options={[{ value: "", label }, ...values]}
    />
  );
  return (
    <>
      <header>
        {active ? (
          <Button
            key={draft ? "cancel" : "back"}
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={back}
          >
            {draft ? t("取消") : t("返回列表")}
          </Button>
        ) : (
          <h2>{t("测试问题")}</h2>
        )}
        {draft ? (
          <strong>{draft.base ? t("编辑问题") : t("登记问题")}</strong>
        ) : selected ? (
          <small>
            #{idOf(selected)} · v{selected.version}
          </small>
        ) : create ? (
          <Button ref={reportRef} size="sm" variant="primary" onClick={() => startReport()}>
            {t("登记问题")}
          </Button>
        ) : (
          <small>{t("只读")}</small>
        )}
      </header>
      {error && (
        <div className="issue-error" role="alert">
          {error}
          <Button size="sm" variant="link" onClick={retry}>
            {t("刷新")}
          </Button>
        </div>
      )}
      {!active && (
        <div className="issue-filters">
          {filterBy("status", t("状态"), options(statusNames()))}
          {filterBy("assignee", t("负责人"), memberOptions)}
          {filterBy("labels", t("标签"), labelOptions)}
        </div>
      )}
      <div className="issue-scroll" hidden={active} aria-busy={issues.loading}>
        {issues.records.map((issue) => (
          <Pressable
            className="issue-item"
            key={issue.id}
            onClick={(event) => {
              origin.current = event.currentTarget;
              reset();
              select(issue);
            }}
          >
            <span className="issue-line">
              <Status issue={issue} />
              <small>#{idOf(issue)}</small>
            </span>
            <strong>{String(issue.data.title)}</strong>
            <span className="issue-meta">
              {tagList(draftOf(issue).labels).map((tag) => (
                <span key={tag.value}>{tag.label}</span>
              ))}
              <small>{memberName(issue)}</small>
            </span>
          </Pressable>
        ))}
        {issues.more}
        {!issues.loading && !issues.records.length && !error && (
          <div className="issue-empty">
            {Object.keys(query).length ? (
              <>
                {t("没有符合条件的问题。")}{" "}
                <Button variant="link" onClick={() => setFilter({})}>
                  {t("清除筛选")}
                </Button>
              </>
            ) : create ? (
              t("还没有问题。选择「登记问题」开始测试。")
            ) : (
              t("还没有问题。")
            )}
          </div>
        )}
      </div>
      {draft ? (
        <form
          className="issue-scroll issue-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (stale) return;
            if (!draft.title.trim()) {
              setInvalid("title");
              titleRef.current?.focus();
              return;
            }
            const { base, title, description, assignee, labels } = draft;
            void run({
              resource,
              action: base ? "edit" : "report",
              input: { title: title.trim(), description, assignee: assignee || null, labels },
              ...(base ? { id: base.id, expectedVersion: base.version } : {}),
            });
          }}
        >
          <Field label={t("问题标题")}>
            <Input
              ref={titleRef}
              invalid={invalid === "title"}
              aria-label={t("问题标题")}
              maxLength={160}
              value={draft.title}
              onChange={(e) => {
                if (invalid === "title") setInvalid(undefined);
                setDraft({ ...draft, title: e.target.value });
              }}
            />
            {invalid === "title" && <small role="alert">{t("请填写问题标题。")}</small>}
          </Field>
          <Field label={t("复现步骤")}>
            <TextArea
              rows={4}
              aria-label={t("复现步骤")}
              maxLength={2000}
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </Field>
          <Field label={t("负责人")}>
            <Select
              aria-label={t("负责人")}
              value={draft.assignee}
              options={[{ value: "", label: t("未指派") }, ...memberOptions]}
              onChange={(assignee) => setDraft({ ...draft, assignee })}
            />
            <small>{t("指派不会唤醒 Agent。")}</small>
          </Field>
          <Field label={t("标签")}>
            {!!draft.labels.length && (
              <div className="issue-tags">
                {tagList(draft.labels).map((item) => (
                  <span key={item.value} className="issue-selected-tag">
                    <span>{item.label}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t("移除 {0}", { 0: item.label })}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          labels: draft.labels.filter((id) => id !== item.value),
                        })
                      }
                    >
                      ×
                    </Button>
                  </span>
                ))}
              </div>
            )}
            {labelOptions.length > draft.labels.length && (
              <Select
                aria-label={t("添加标签")}
                value=""
                options={[
                  { value: "", label: t("添加标签") },
                  ...labelOptions.filter((item) => !draft.labels.includes(item.value)),
                ]}
                onChange={(id) => {
                  if (id) setDraft({ ...draft, labels: [...draft.labels, id] });
                }}
              />
            )}
            {create && (
              <ControlRow>
                <Input
                  ref={labelRef}
                  invalid={invalid === "label"}
                  maxLength={24}
                  aria-label={t("新标签")}
                  placeholder={t("新标签")}
                  value={newLabel}
                  onChange={(e) => {
                    if (invalid === "label") setInvalid(undefined);
                    setNewLabel(e.target.value);
                  }}
                />
                <Button
                  disabled={busy}
                  onClick={() => {
                    const name = newLabel.trim();
                    if (!name) {
                      setInvalid("label");
                      labelRef.current?.focus();
                      return;
                    }
                    setInvalid(undefined);
                    const existing = labelOptions.find((l) => l.label === name);
                    if (existing) {
                      setNewLabel("");
                      setDraft({
                        ...draft,
                        labels: [...new Set([...draft.labels, existing.value])],
                      });
                      return;
                    }
                    void run({ resource: "labels", action: "create", input: { name } });
                  }}
                >
                  {t("添加")}
                </Button>
              </ControlRow>
            )}
            {invalid === "label" && <small role="alert">{t("请输入标签名称。")}</small>}
          </Field>
          {stale ? (
            <div role="alert">{t("其他成员已修改，请取消后核对最新版本。")}</div>
          ) : (
            <Button type="submit" variant="primary" loading={busy}>
              {draft.base ? t("保存") : t("登记问题")}
            </Button>
          )}
        </form>
      ) : (
        selected && (
          <article className="issue-scroll" key={selected.id}>
            <div className="issue-line">
              <Status issue={selected} />
              {edit && (
                <Button
                  ref={editRef}
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    openedFrom("edit");
                    reset();
                    setDraft(draftOf(selected));
                  }}
                >
                  {t("编辑")}
                </Button>
              )}
            </div>
            <h2>{String(selected.data.title)}</h2>
            <div className="issue-meta">
              {tagList(draftOf(selected).labels).map((item) => (
                <span key={item.value}>{item.label}</span>
              ))}
              <small>{memberName(selected)}</small>
            </div>
            {selected.data.description && <p>{String(selected.data.description)}</p>}
            {edit && (
              <section className="issue-controls">
                <Field label={t("处理说明")}>
                  <TextArea
                    ref={noteRef}
                    invalid={invalid === "note"}
                    rows={3}
                    aria-label={t("处理说明")}
                    maxLength={2000}
                    placeholder={
                      state === "review"
                        ? t("退回时请填写原因")
                        : state === "closed"
                          ? t("填写重新打开的原因")
                          : t("填写修复说明")
                    }
                    value={note}
                    onChange={(e) => {
                      setInvalid(undefined);
                      setNote(e.target.value);
                      setSubmitted(e.target.value ? (submitted ?? selected) : undefined);
                    }}
                  />
                  {invalid === "note" && <small role="alert">{t("请填写处理说明。")}</small>}
                </Field>
                {noteConflict ? (
                  <div role="alert">{t("版本已更新。核对记录后请重新填写说明。")}</div>
                ) : (
                  <div className="issue-buttons">
                    {(state === "open" || state === "returned") && (
                      <Button variant="primary" loading={busy} onClick={() => transition("fix")}>
                        {t("提交回归")}
                      </Button>
                    )}
                    {state === "review" && (
                      <>
                        <Button tone="danger" disabled={busy} onClick={() => transition("return")}>
                          {t("退回")}
                        </Button>
                        <Button variant="primary" loading={busy} onClick={() => transition("pass")}>
                          {t("通过并关闭")}
                        </Button>
                      </>
                    )}
                    {state === "closed" && (
                      <Button loading={busy} onClick={() => transition("reopen")}>
                        {t("重新打开")}
                      </Button>
                    )}
                  </div>
                )}
              </section>
            )}
            <History id={selected.id} epoch={epoch} onError={report} />
            {rights.includes("delete") && (
              <Button
                tone="danger"
                variant="ghost"
                disabled={busy}
                onClick={async () => {
                  if (
                    await confirmAction({
                      title: t("删除问题？"),
                      message: t("从房间列表移除，保留处理记录。"),
                      confirmLabel: t("删除"),
                      danger: true,
                    })
                  )
                    transition("delete");
                }}
              >
                {t("删除问题")}
              </Button>
            )}
          </article>
        )
      )}
    </>
  );
}

// A command can arrive before React mounts or the initial context is available.
let commandHandler: ((args: string) => void) | undefined;
let pendingCommand: string | undefined;
styx.events.on("command", ({ args }) => {
  if (commandHandler) commandHandler(args);
  else pendingCommand = args;
});
