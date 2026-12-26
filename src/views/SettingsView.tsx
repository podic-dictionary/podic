import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import {
  attributions, deleteUserDict, fetchCatalog, listPacks, listUserDict, saveSettings, testProvider,
} from "../api";
import type { LanguageConfig, PackInfo, UserDictEntry } from "../types";
import ConfirmDialog from "../components/ConfirmDialog";
import NoticeDialog from "../components/NoticeDialog";
import Seg from "../components/SegmentedControl";
import {
  ChevronLeftIcon, EyeIcon, EyeOffIcon, GripIcon, PlusIcon, TrashIcon, XIcon, ZapIcon,
} from "../components/icons";
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import type { DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
// 二级页按需加载：设置首页不进入这三页时不必下载（2145 行 + @dnd-kit 依赖）
const PacksView = lazy(() => import("./PacksView"));
const PromptsView = lazy(() => import("./PromptsView"));
const TtsView = lazy(() => import("./TtsView"));
import SettingsSearch from "../components/SettingsSearch";
import { LANG_PRESETS } from "../components/LanguageSwitcher";
import { setSettingsDirty } from "../lib/dirtyStore";
import { searchPresets, type ProviderPreset } from "../providerPresets";
import { openExternal, PACK_GUID_URL } from "../links";
import { useSettings, type FontScale, type Hand, type ThemeMode } from "../SettingsContext";

/** 二级页懒加载占位：保持卡片外形，避免下载时整页闪白 */
function SubPageFallback() {
  return (
    <div className="mx-auto max-w-2xl p-4">
      <div className="h-6 w-24 animate-pulse rounded-md bg-zinc-200/70 dark:bg-zinc-700/50" />
      <div className="mt-4 podic-card rounded-2xl bg-white/85 p-4 dark:bg-zinc-900/80">
        <div className="space-y-2.5">
          <div className="h-4 w-2/3 animate-pulse rounded bg-zinc-200/70 dark:bg-zinc-700/50" />
          <div className="h-4 w-1/2 animate-pulse rounded bg-zinc-200/70 dark:bg-zinc-700/50" />
        </div>
      </div>
    </div>
  );
}

interface ModelRow {
  name: string; // 真实模型名（发请求用）
  label: string; // 展示名称（可空，仅用于界面显示）
}

interface Draft {
  id: string;
  name: string;
  protocol: "openai" | "anthropic";
  base_url: string;
  api_key: string;
  models: ModelRow[]; // 逐行列表输入
  active_model: string; // 不在表单展示，保存时同步为列表第一项
  max_tokens: string; // 输出额度覆盖（空 = 按任务内置值）
  thinking: string; // auto | off
}

/// 已保存 Key 的掩码：真实 key 不回传浏览器，字段以掩码占位；保存时含掩码 = 未修改
const KEY_MASK = "••••••••";

const emptyDraft = (): Draft => ({
  id: `p-${Date.now()}`,
  name: "",
  protocol: "openai",
  base_url: "",
  api_key: "",
  models: [],
  active_model: "",
  max_tokens: "",
  thinking: "auto",
});
const firstModel = (d: Draft) => d.models.map((r) => r.name.trim()).filter(Boolean)[0];

const inputCls =
  "rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-emerald-400 dark:border-zinc-700 dark:bg-zinc-950 dark:focus:border-emerald-600";
const inputRow = `${inputCls} w-full`;

const THEME_OPTS: { id: ThemeMode; label: string }[] = [
  { id: "light", label: "亮色" },
  { id: "dark", label: "暗色" },
  { id: "system", label: "跟随系统" },
];

const FONT_OPTS: { id: FontScale; label: string }[] = [
  { id: "small", label: "小" },
  { id: "default", label: "标准" },
  { id: "large", label: "大" },
];

const HAND_OPTS: { id: Hand; label: string }[] = [
  { id: "right", label: "右手" },
  { id: "left", label: "左手" },
];


function Row({ label, hint, onClick }: { label: string; hint?: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="podic-card flex w-full items-center justify-between rounded-2xl bg-white/88 px-4 py-3.5 text-left backdrop-blur transition-all duration-200 hover:border-emerald-300/80 dark:bg-zinc-900/80 dark:hover:border-emerald-700/60"
    >
      <span className="text-sm font-medium text-zinc-800 dark:text-zinc-100">{label}</span>
      <span className="flex items-center gap-1.5 text-xs text-zinc-400 dark:text-zinc-500">
        {hint}
        <span aria-hidden className="text-sm text-zinc-300 dark:text-zinc-600">›</span>
      </span>
    </button>
  );
}

/// 二级页头部：返回按钮独立一行、样式醒目（系统返回手势/返回键同语义）
function SubHeader({
  title,
  onBack,
  right,
}: {
  title: string;
  onBack: () => void;
  right?: React.ReactNode;
}) {
  return (
    <>
      <button
        onClick={onBack}
        className="flex w-full items-center gap-2 rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-sm text-zinc-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50/60 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-emerald-700 dark:hover:bg-emerald-950/40"
      >
        <ChevronLeftIcon size={16} className="text-emerald-600 dark:text-emerald-400" />
        返回设置
      </button>
      <div className="mt-3 flex items-center gap-2">
        <h1 className="text-lg font-medium">{title}</h1>
        {right}
      </div>
    </>
  );
}

export type SettingsSub = null | "ai" | "about" | "packs" | "userdict" | "languages" | "tts" | "prompts";

/// 语言管理的一行（dnd-kit 可排序）：抓手拖动换序，顺序即切换器渲染顺序
function SortableLangRow({
  lang,
  isCurrent,
  disabled,
  onRemove,
  children,
}: {
  lang: LanguageConfig;
  isCurrent: boolean;
  disabled: boolean;
  onRemove: (code: string) => void;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: lang.code,
    disabled,
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`podic-card flex items-center gap-2 rounded-2xl p-3 ${isDragging ? "z-10 opacity-80 shadow-lg" : ""}`}
    >
      <button
        {...attributes}
        {...listeners}
        className="cursor-grab touch-none p-1 text-zinc-300 active:cursor-grabbing dark:text-zinc-600"
        title="拖动排序"
        aria-label={`拖动调整 ${lang.name} 顺序`}
      >
        <GripIcon size={16} />
      </button>
      {children}
      {isCurrent ? (
        <span className="text-xs text-zinc-300 dark:text-zinc-600">使用中</span>
      ) : (
        <button
          onClick={() => onRemove(lang.code)}
          disabled={disabled}
          className="rounded-lg p-2 text-zinc-300 transition-colors hover:bg-red-50 hover:text-red-500 disabled:opacity-40 dark:text-zinc-600 dark:hover:bg-red-950"
          title={disabled ? "语言列表暂不可修改" : "移出语言列表"}
        >
          <TrashIcon size={15} />
        </button>
      )}
    </div>
  );
}

/// 语言管理：注册语言的增删改与拖拽排序（「移出」只隐藏入口，词条/收藏/文章/标记全部保留，
/// 重新添加即恢复）；无词典包的语言靠 AI 补词（user_dict）积累词库
function LanguagesPage({
  onBack,
  curLang,
}: {
  onBack: () => void;
  curLang: string;
}) {
  const { languages, setLanguages, languagesFailed } = useSettings();
  const [packs, setPacks] = useState<PackInfo[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  // 行内编辑态：null=浏览；编辑 name 与 short（code 不可改）
  const [editing, setEditing] = useState<{ code: string; short: string } | null>(null);
  // 添加表单：下拉预设（"custom"=自定义码）；自动填的 name/short 可改
  const [pick, setPick] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [short, setShort] = useState("");
  // 添加成功后的离线词典提示（有已装包或更新源可装时引导跳转）
  const [packHint, setPackHint] = useState<{ title: string; message: string; actionLabel: string; code: string } | null>(null);

  // distance:6px 的激活阈值——列表滚动不误触发拖拽（触摸/鼠标统一 PointerSensor）
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = languages.findIndex((l) => l.code === active.id);
    const to = languages.findIndex((l) => l.code === over.id);
    if (from < 0 || to < 0) return;
    setLanguages(arrayMove(languages, from, to)).catch(() => {}); // 顺序即切换器渲染顺序
  };

  const reloadPacks = () => listPacks().then((r) => setPacks(r.packs)).catch(() => setPacks([]));
  useEffect(() => {
    reloadPacks();
  }, []);

  const hasPack = (l: string) => packs.some((p) => p.lang === l);
  const unregisteredPacks = packs.filter((p) => !languages.some((l) => l.code === p.lang));
  const presets = LANG_PRESETS.filter((l) => !languages.some((x) => x.code === l.code));
  const disabled = busy || languagesFailed;

  const apply = async (next: LanguageConfig[], what: string) => {
    setBusy(true);
    setErr("");
    try {
      await setLanguages(next);
    } catch (e) {
      setErr(`${what}失败: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = () => {
    if (!editing) return;
    const sh = editing.short.trim();
    apply(
      languages.map((l) =>
        l.code === editing.code ? { ...l, short: sh || null } : l,
      ),
      "保存",
    ).then(() => setEditing(null));
  };

  const add = () => {
    const c = pick === "custom" ? code.trim().toLowerCase() : pick;
    // 语言完整名称：预设语言取标准名（不可编辑），自定义码时用手填名
    const preset = LANG_PRESETS.find((x) => x.code === c);
    const n = (pick === "custom" ? name.trim() : preset?.name ?? name.trim());
    if (!/^[a-z]{2,4}$/.test(c)) {
      setErr("语言码需 2-4 位小写字母（如 de、ko、es）");
      return;
    }
    if (["main", "temp", "auto"].includes(c)) {
      setErr(`语言码 ${c} 是保留名`);
      return;
    }
    if (!n) {
      setErr("请填语言名（如「德语」）");
      return;
    }
    if (languages.some((l) => l.code === c)) {
      setErr(`语言 ${c} 已在列表中`);
      return;
    }
    apply(
      [...languages, { code: c, name: n, short: short.trim() || null }],
      "添加",
    ).then(() => {
      setPick("");
      setCode("");
      setName("");
      setShort("");
      void checkPackHint(c, n);
    });
  };

  // 添加语言后看有没有离线词典可用：已装→查看；更新源可装→去安装（跳词典列表定位到该语言）
  const checkPackHint = async (c: string, n: string) => {
    try {
      const [installed, cat] = await Promise.all([
        listPacks().then((r) => r.packs.find((p) => p.lang === c)).catch(() => null),
        // catalog 可能 undefined（端点异常/旧后端）：?? [] 防 find 崩掉连累 installed 分支
        fetchCatalog()
          .then((cc) => cc ?? [])
          .catch(() => [] as Awaited<ReturnType<typeof fetchCatalog>>),
      ]);
      if (installed) {
        setPackHint({ title: "已添加", message: `「${n}」的离线词典已安装（v${installed.version}）。`, actionLabel: "查看", code: c });
        return;
      }
      const item = cat.find((x) => x.lang === c);
      if (item) {
        const count = item.entry_count ? `${Math.round(item.entry_count / 10000)} 万词条、` : "";
        const size = item.size ? `${Math.round(item.size / 1048576)}MB` : "体积未知";
        setPackHint({
          title: "发现离线词典",
          message: `「${n}」有可安装的词典包 v${item.version}（${count}${size}）。安装后离线可查，不装也能由 AI 补全词条。`,
          actionLabel: "去安装",
          code: c,
        });
      }
      // 两边都没有：不弹（页面说明已写明 AI 补全路径）
    } catch {
      // 更新源不可达：不弹
    }
  };

  const inputCls =
    "rounded-lg border border-zinc-200 bg-transparent px-2 py-1.5 text-sm outline-none dark:border-zinc-700 dark:bg-zinc-950";

  return (
    <div className="mx-auto max-w-2xl p-4">
      <SubHeader title="语言" onBack={onBack} />
      <p className="mt-1 text-xs text-zinc-400">
        点「编辑」只能修改展示简写（如「英语」→「En」），完整名称与代码在下方「添加语言」录入；移出只隐藏切换入口，词条、收藏、文章与生词标记全部保留，重新添加即恢复。
        没有词典包的语言查询时由 AI 自动补录词条（需配置 AI Provider）。
      </p>

      <div className="mt-4">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
        >
          <SortableContext items={languages.map((l) => l.code)} strategy={verticalListSortingStrategy}>
            <div className="space-y-2">
              {languages.map((l) => (
                <SortableLangRow
                  key={l.code}
                  lang={l}
                  isCurrent={l.code === curLang}
                  disabled={busy || languagesFailed}
                  onRemove={setConfirmRemove}
                >
                  {editing?.code === l.code ? (
                    <div className="flex flex-1 flex-wrap items-center gap-2">
                      {/* 名称与代码不可编辑（编辑只改展示简写）；名称/代码在「添加语言」表单录入 */}
                      <span className="text-sm text-zinc-600 dark:text-zinc-300">{l.name}</span>
                      <span className="text-xs text-zinc-400">{l.code}</span>
                      <input
                        value={editing.short}
                        onChange={(e) => setEditing({ ...editing, short: e.target.value })}
                        placeholder="简写（用于展示）"
                        className={`${inputCls} w-28`}
                      />
                      <button
                        onClick={saveEdit}
                        disabled={busy}
                        className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        保存
                      </button>
                      <button
                        onClick={() => setEditing(null)}
                        className="rounded-lg px-2.5 py-1.5 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-zinc-800 dark:text-zinc-200">
                        {l.name}
                        {l.short && l.short !== l.name && (
                          <span className="ml-1.5 text-xs text-zinc-400">（{l.short}）</span>
                        )}
                        {l.code === curLang && (
                          <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300">
                            当前
                          </span>
                        )}
                        {!hasPack(l.code) && (
                          <span className="ml-2 rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                            无词典包
                          </span>
                        )}
                      </p>
                      <p className="mt-0.5 text-xs text-zinc-400">{l.code}</p>
                    </div>
                  )}
                  {editing?.code !== l.code && (
                    <button
                      onClick={() => setEditing({ code: l.code, short: l.short ?? "" })}
                      disabled={disabled}
                      className="rounded-lg px-2 py-1 text-xs text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600 disabled:opacity-40 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
                      title="编辑展示简写"
                    >
                      编辑
                    </button>
                  )}
                </SortableLangRow>
              ))}
            </div>
          </SortableContext>
        </DndContext>
      </div>

      {unregisteredPacks.length > 0 && (
        <div className="mt-5">
          <p className="text-xs text-zinc-400">已安装词典包但不在语言列表：</p>
          <div className="mt-2 space-y-2">
            {unregisteredPacks.map((p) => (
              <div key={p.lang} className="podic-card flex items-center gap-3 rounded-2xl p-3">
                <div className="flex-1 text-sm text-zinc-600 dark:text-zinc-300">
                  {p.lang} · {p.pack_id} v{p.version}
                </div>
                <button
                  onClick={() => apply([...languages, { code: p.lang, name: p.lang, short: null }], "加入")}
                  disabled={disabled}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-700 disabled:opacity-40"
                >
                  加入列表
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {!languagesFailed ? (
        <div className="podic-card mt-5 rounded-2xl p-4">
          <p className="text-sm text-zinc-700 dark:text-zinc-300">添加语言</p>
          <p className="mt-0.5 text-xs text-zinc-400">语言的完整名称与代码在这里录入；已有语言仅可在列表中编辑展示简写。</p>
          <div className="mt-2 space-y-2">
            <select
              value={pick}
              onChange={(e) => {
                setPick(e.target.value);
                setErr("");
                if (e.target.value && e.target.value !== "custom") {
                  const p = LANG_PRESETS.find((x) => x.code === e.target.value);
                  if (p) {
                    setName(p.name);
                    setShort(p.short ?? "");
                  }
                }
              }}
              className={`${inputCls} w-full`}
            >
              <option value="">选择语言…</option>
              {presets.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}（{p.code}）
                </option>
              ))}
              <option value="custom">自定义语言码…</option>
            </select>
            {pick === "custom" && (
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="语言码（2-4 位小写字母，如 is）"
                className={`${inputCls} w-full`}
              />
            )}
            <div className="flex gap-2">
              {/* 语言完整名称来自预设标准名（下拉带出，不可编辑）；仅自定义语言码时才需要手动命名 */}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                readOnly={pick !== "custom"}
                placeholder="语言名"
                className={`${inputCls} min-w-0 flex-1 ${pick !== "custom" ? "text-zinc-500" : ""}`}
              />
              <input
                value={short}
                onChange={(e) => setShort(e.target.value)}
                placeholder="简写"
                className={`${inputCls} w-16 shrink-0`}
              />
              <button
                onClick={add}
                disabled={busy || !pick}
                className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                添加
              </button>
            </div>
          </div>
          {err && <p className="mt-2 text-xs text-red-500">{err}</p>}
        </div>
      ) : (
        <p className="mt-5 text-sm text-red-500">语言列表加载失败，请检查服务后重试（重进本页）</p>
      )}

      <div className="mt-5">
        <button
          onClick={() => openExternal(PACK_GUID_URL)}
          className="text-xs text-emerald-600 hover:underline dark:text-emerald-400"
        >
          想构建完整的离线词典包？看「创建词典包」教程 →
        </button>
      </div>

      <ConfirmDialog
        open={confirmRemove !== null}
        title="移出语言列表？"
        message={`「${languages.find((l) => l.code === confirmRemove)?.name ?? ""}」将从语言切换中隐藏；词条、收藏、文章与生词标记全部保留，重新添加即恢复。`}
        confirmText="移出"
        onConfirm={() => {
          if (confirmRemove) apply(languages.filter((l) => l.code !== confirmRemove), "移出");
          setConfirmRemove(null);
        }}
        onCancel={() => setConfirmRemove(null)}
      />

      <NoticeDialog
        open={packHint !== null}
        title={packHint?.title ?? ""}
        message={packHint?.message}
        action={
          packHint
            ? {
                label: packHint.actionLabel,
                run: () => {
                  // 词典列表页按 ?lang= 定位到该语言的卡片（已装卡或占位卡）并高亮
                  window.location.hash = `#/settings/packs?lang=${packHint.code}`;
                },
              }
            : undefined
        }
        onClose={() => setPackHint(null)}
      />
    </div>
  );
}

/// AI 词典：阅读器里 AI 补录的词条（词典扩充源），可搜索/删除
function UserDictPage({ onBack }: { onBack: () => void }) {
  const [q, setQ] = useState("");
  const [entries, setEntries] = useState<UserDictEntry[] | null>(null);
  const [confirmDel, setConfirmDel] = useState<UserDictEntry | null>(null);

  const [loadErr, setLoadErr] = useState("");

  useEffect(() => {
    const t = window.setTimeout(() => {
      listUserDict(undefined, q.trim())
        .then((rows) => {
          setEntries(rows);
          setLoadErr("");
        })
        .catch((e) => {
          // 失败不能吞成空列表——否则存量词条全部「消失」还无从排查
          setEntries([]);
          setLoadErr(e instanceof Error ? e.message : String(e));
        });
    }, 200);
    return () => window.clearTimeout(t);
  }, [q]);

  const firstZh = (e: UserDictEntry) => {
    try {
      const arr = JSON.parse(e.senses) as { zh?: string }[];
      return arr.map((x) => x.zh).filter(Boolean).join("；");
    } catch {
      return "";
    }
  };

  return (
    <div className="mx-auto max-w-2xl p-4">
      <SubHeader title="AI 词典" onBack={onBack} />
      <p className="mt-1 text-xs text-zinc-400">
        阅读时遇到词典缺词，AI 自动补录到这里，之后查词/阅读直接命中
      </p>

      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="搜索词条…"
        className="mt-3 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-emerald-400 dark:border-zinc-700 dark:bg-zinc-950 dark:focus:border-emerald-600"
      />

      {entries === null && <p className="py-8 text-center text-sm text-zinc-400">加载中…</p>}
      {entries !== null && entries.length === 0 && (
        loadErr ? (
          <p className="py-8 text-center text-sm text-red-500">加载失败：{loadErr}</p>
        ) : (
          <p className="py-8 text-center text-sm text-zinc-400">{q ? "无匹配词条" : "还没有补录词条"}</p>
        )
      )}

      <ul className="mt-3 space-y-2">
        {(entries ?? []).map((e) => {
          let pos: string[] = [];
          try {
            pos = e.pos ? (JSON.parse(e.pos) as string[]) : [];
          } catch { /* 忽略坏数据 */ }
          return (
            <li
              key={e.id}
              className="flex items-center gap-3 rounded-2xl border border-zinc-200/80 bg-white/85 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/80"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">
                  <span className="font-dict text-base">{e.headword}</span>
                  {e.reading && <span className="ml-2 text-xs text-zinc-400">{e.reading}</span>}
                  {pos.map((x) => (
                    <span key={x} className="ml-2 rounded bg-emerald-50 px-1 py-0.5 text-xs text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400">
                      {x}
                    </span>
                  ))}
                  <span className="ml-2 rounded bg-zinc-100 px-1 py-0.5 text-xs text-zinc-400 dark:bg-zinc-800">{e.lang}</span>
                </p>
                <p className="mt-0.5 truncate text-xs text-zinc-400">{firstZh(e)}</p>
              </div>
              <button
                onClick={() => setConfirmDel(e)}
                title="删除词条"
                className="p-2 text-zinc-300 transition-colors hover:text-red-500 dark:text-zinc-600"
              >
                <TrashIcon size={15} />
              </button>
            </li>
          );
        })}
      </ul>

      <ConfirmDialog
        open={confirmDel !== null}
        title="删除这个词条？"
        message={`「${confirmDel?.headword ?? ""}」将从 AI 词典移除，下次查词或阅读点词时会重新补录。`}
        confirmText="删除"
        onConfirm={() => {
          if (confirmDel) {
            const del = confirmDel;
            deleteUserDict(del.id)
              .then(() => setEntries((es) => es?.filter((x) => x.id !== del.id) ?? es))
              .catch(() => {});
          }
          setConfirmDel(null);
        }}
        onCancel={() => setConfirmDel(null)}
      />
    </div>
  );
}

export default function SettingsView({
  sub,
  setSub,
  curLang,
}: {
  sub: SettingsSub;
  setSub: (s: SettingsSub) => void;
  /** 当前查询语言（语言管理页标记 + 移出保护用） */
  curLang: string;
}) {
  const {
    providers, manifestUrl, loaded, reload,
    languages,
    theme, setTheme, fontScale, setFontScale,
    hand, setHand, autoComplete, setAutoComplete,
  } = useSettings();
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [manifest, setManifest] = useState("");
  const [status, setStatus] = useState("");
  const [testing, setTesting] = useState<string>("");
  const [testRes, setTestRes] = useState<Record<string, { ok: boolean; msg: string } | undefined>>({});
  const [showKey, setShowKey] = useState<Record<string, boolean>>({});
  const [sources, setSources] = useState<{ name: string; url: string; license: string }[]>([]);
  // AI Provider 添加面板：开合 + 搜索词（预设列表模糊匹配）
  const [adding, setAdding] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  // 未保存检测：草稿签名与已存 providers 对比（掩码 key 视同未改）；离开提示用
  const [leaveAiAsk, setLeaveAiAsk] = useState(false);
  const draftSig = (d: Pick<Draft, "name" | "protocol" | "base_url" | "api_key" | "models" | "max_tokens" | "thinking">) =>
    [
      d.name, d.protocol, d.base_url,
      d.api_key === KEY_MASK ? "" : d.api_key,
      d.models.map((m) => `${m.name}|${m.label}`).join(";"),
    ].join("\u00a7");
  const aiDirty = useMemo(
    () => {
      if (!loaded) return false;
      const a = drafts.map(draftSig);
      const b = providers.map((p) => ({
        name: p.name, protocol: p.protocol, base_url: p.base_url,
        max_tokens: p.max_tokens ? String(p.max_tokens) : "", thinking: p.thinking || "auto",
        api_key: p.has_key ? KEY_MASK : "",
        models: p.models.map((m) => ({ name: m, label: p.labels?.[m] ?? "" })),
      })).map(draftSig);
      return JSON.stringify(a) !== JSON.stringify(b);
    },
    [loaded, drafts, providers],
  );
  useEffect(() => { setSettingsDirty(aiDirty); }, [aiDirty]);

  useEffect(() => {
    if (loaded) {
      setDrafts(
        providers.map((p) => ({
          ...p,
          api_key: p.has_key ? KEY_MASK : "",
          max_tokens: p.max_tokens ? String(p.max_tokens) : "",
          thinking: p.thinking || "auto",
          models: p.models.map((m) => ({ name: m, label: p.labels?.[m] ?? "" })),
        })),
      );
      setManifest(manifestUrl);
    }
  }, [loaded, providers, manifestUrl]);

  // 只在进入「关于」时拉取致谢数据（本视图常驻挂载，别在启动期白发请求）
  useEffect(() => {
    if (sub !== "about") return;
    attributions().then((r) => setSources(r.sources)).catch(() => {});
  }, [sub]);

  const patch = (id: string, kv: Partial<Draft>) =>
    setDrafts((ds) => ds.map((d) => (d.id === id ? { ...d, ...kv } : d)));

  const onSave = async (): Promise<boolean> => {
    // 校验：填了内容的 Provider 必须有名称；全空的草稿静默跳过
    // （api_key 为掩码 "••••" 时表示已存有 key，要算作有内容，避免丢配置）
    const nonEmpty = (d: Draft) =>
      Boolean(d.name.trim() || d.base_url.trim() || d.api_key.trim() || d.models.some((r) => r.name.trim()));
    for (const d of drafts) {
      if (nonEmpty(d) && !d.name.trim()) {
        setStatus("请先填写 Provider 名称再保存");
        return false;
      }
    }
    setStatus("保存中…");
    try {
      await saveSettings({
        providers: drafts
          .filter(nonEmpty)
          .map((d) => {
            const models = d.models.map((r) => r.name.trim()).filter(Boolean);
            const labels = Object.fromEntries(
              d.models
                .filter((r) => r.name.trim() && r.label.trim())
                .map((r) => [r.name.trim(), r.label.trim()]),
            );
            return {
              id: d.id,
              name: d.name.trim(),
              protocol: d.protocol,
              base_url: d.base_url.trim(),
              api_key: d.api_key.includes("•") ? "" : d.api_key,
              models,
              labels,
              max_tokens: d.max_tokens.trim() ? Number(d.max_tokens.trim()) : null,
              thinking: d.thinking || "auto",
              // 表单没有单独的默认模型入口：跟随模型列表第一项
              active_model: models[0] ?? "",
            };
          }),
        manifest_url: manifest,
      });
      await reload();
      setStatus("已保存 ✓");
      setTimeout(() => setStatus(""), 2000);
      return true;
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  const onTest = async (id: string) => {
    setTesting(id);
    try {
      const d = drafts.find((x) => x.id === id)!;
      // 测试用表单当前值（草稿直传后端），不再自动保存——保存必须是显式动作，
      // 测试触发的隐式保存曾把用户没确认的半成品状态写进配置
      const model = firstModel(d);
      const r = await testProvider(id, model, {
        protocol: d.protocol,
        base_url: d.base_url,
        // 掩码/空 = 用已存 key 测；重输的 key 直接用
        api_key: d.api_key === KEY_MASK ? "" : d.api_key,
      });
      setTestRes((m) => ({
        ...m,
        [id]: r.ok
          ? { ok: true, msg: `已连通，${model || "（未指定模型）"} · ${r.latency_ms}ms` }
          : { ok: false, msg: `失败：${r.error}` },
      }));
    } catch (e) {
      setTestRes((m) => ({
        ...m,
        [id]: { ok: false, msg: e instanceof Error ? e.message : String(e) },
      }));
    } finally {
      setTesting("");
    }
  };

  // ---- 二级页：AI Provider ----
  if (sub === "ai") {
    const addPreset = (p?: ProviderPreset) => {
      const draft = p
        ? {
            ...emptyDraft(),
            name: p.label,
            protocol: p.protocol,
            base_url: p.baseUrl,
            models: p.models.map((m) => ({ name: m, label: "" })),
          }
        : emptyDraft();
      setDrafts((ds) => [...ds, draft]);
      setAdding(false);
      setAddQuery("");
      // 新块在页面尾部：滚动定位 + 呼吸高亮，让「添加成功」直接可见
      requestAnimationFrame(() => {
        const el = document.getElementById(`provider-${draft.id}`);
        el?.scrollIntoView({ block: "start", behavior: "smooth" });
        el?.classList.add("search-flash");
        window.setTimeout(() => el?.classList.remove("search-flash"), 2000);
      });
    };
    return (
      <div className="mx-auto max-w-2xl p-4">
        <SubHeader
          title="AI Provider"
          onBack={() => (aiDirty ? setLeaveAiAsk(true) : setSub(null))}
          right={
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {/* 保存按钮即未保存状态指示：有修改=实心+红点，干净=描边，失败=红可重试 */}
              <button
                onClick={onSave}
                disabled={status === "保存中…"}
                title={status.startsWith("已保存") ? "" : status}
                className={aiDirty
                  ? "relative rounded-xl bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-700"
                  : status.includes("失败")
                    ? "relative rounded-xl bg-red-500 px-3 py-1.5 text-xs text-white hover:bg-red-600"
                    : "relative rounded-xl border border-zinc-300 px-3 py-1.5 text-xs text-zinc-500 hover:border-emerald-400 hover:text-emerald-600 dark:border-zinc-700 dark:text-zinc-400"}
              >
                {status === "保存中…" ? "保存中…" : status.includes("失败") ? "保存失败·重试" : status.startsWith("已保存") ? "已保存 ✓" : "保存设置"}
                {aiDirty && status !== "保存中…" && (
                  <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border border-white bg-red-500 dark:border-zinc-950" aria-hidden />
                )}
              </button>
              <button
                onClick={() => setAdding((v) => !v)}
                className="flex shrink-0 items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-700"
              >
                <PlusIcon size={13} /> 添加
              </button>
            </div>
          }
        />

        {/* 添加面板：搜索预设（label/别名/URL 模糊匹配）或直接自定义 */}
        {adding && (
          <div className="mt-3 rounded-2xl border border-zinc-200 bg-white/85 p-3 dark:border-zinc-800 dark:bg-zinc-900/80">
            <input
              autoFocus
              value={addQuery}
              onChange={(e) => setAddQuery(e.target.value)}
              placeholder="搜索厂商：zhipu / kimi / openai / coding…"
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-400 dark:border-zinc-700 dark:bg-zinc-950"
            />
            <button
              onClick={() => addPreset(undefined)}
              className="mt-2 w-full rounded-lg border border-dashed border-zinc-300 px-3 py-2 text-sm text-zinc-500 hover:border-emerald-400 hover:text-emerald-600 dark:border-zinc-700"
            >
              自定义 Provider（手动填全部字段）…
            </button>
            <div className="mt-2 max-h-64 overflow-y-auto">
              {searchPresets(addQuery).map((p) => (
                <button
                  key={p.label}
                  onClick={() => addPreset(p)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm">
                      {p.label}
                      <span className="ml-1.5 text-xs text-zinc-400">
                        {p.protocol === "anthropic" ? "Anthropic 协议" : ""}
                      </span>
                    </span>
                    <span className="block truncate text-xs text-zinc-400">{p.baseUrl}</span>
                  </span>
                  <span aria-hidden className="shrink-0 text-zinc-300">›</span>
                </button>
              ))}
              {searchPresets(addQuery).length === 0 && (
                <p className="px-3 py-2 text-sm text-zinc-400">没有匹配的厂商</p>
              )}
            </div>
          </div>
        )}
        <p className="mt-1 text-xs text-zinc-400">OpenAI 兼容 / Anthropic 双协议</p>

        <div className="mt-3 space-y-3">
          {drafts.map((d) => {
            const tr = testRes[d.id];
            return (
              <div
                key={d.id}
                id={`provider-${d.id}`}
                className="podic-card rounded-2xl bg-white/85 p-4 dark:bg-zinc-900/80"
              >
                {/* 名称独占一行；协议换行（挤一行输入区太窄） */}
                <input
                  value={d.name}
                  onChange={(e) => patch(d.id, { name: e.target.value })}
                  placeholder="未命名 Provider"
                  className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-sm font-medium outline-none transition-colors placeholder:font-normal placeholder:text-zinc-300 focus:border-emerald-400 dark:border-zinc-700 dark:bg-zinc-950 dark:placeholder:text-zinc-600 dark:focus:border-emerald-600"
                />
                <div className="mt-2 flex items-center gap-2">
                  <span className="shrink-0 text-xs text-zinc-400">协议</span>
                  <select
                    value={d.protocol}
                    onChange={(e) => patch(d.id, { protocol: e.target.value as "openai" | "anthropic" })}
                    className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-950"
                  >
                    <option value="openai">OpenAI 兼容</option>
                    <option value="anthropic">Anthropic</option>
                  </select>
                </div>

                <div className="mt-3 space-y-2.5">
                  <div>
                    <p className="mb-1 text-xs text-zinc-400">Base URL</p>
                    <input
                      value={d.base_url}
                      onChange={(e) => patch(d.id, { base_url: e.target.value })}
                      placeholder={d.protocol === "anthropic" ? "留空 = 官方 api.anthropic.com" : "如 https://api.openai.com/v1"}
                      className={inputRow}
                    />
                  </div>

                  <div>
                    <p className="mb-1 text-xs text-zinc-400">输出额度（max tokens，空 = 按任务默认）</p>
                    <input
                      value={d.max_tokens}
                      onChange={(e) => patch(d.id, { max_tokens: e.target.value.replace(/[^0-9]/g, "") })}
                      placeholder="如 4000"
                      inputMode="numeric"
                      className={inputRow}
                    />
                    <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                      思考模型的思考也消耗额度；生成被截断（JSON 残缺、内容为空）时调高
                    </p>
                  </div>

                  <div>
                    <p className="mb-1 text-xs text-zinc-400">思考强度</p>
                    <div className="flex gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800">
                      {[["auto", "自动（模型默认）"], ["off", "关闭（省额度、更快）"]].map(([v, label]) => (
                        <button
                          key={v}
                          onClick={() => patch(d.id, { thinking: v })}
                          className={`flex-1 rounded-lg px-3 py-1.5 text-sm transition-colors ${
                            (d.thinking || "auto") === v
                              ? "bg-white text-emerald-600 shadow-sm dark:bg-zinc-950 dark:text-emerald-400"
                              : "text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                      「关闭」会带 thinking disabled 参数（智谱等支持）；服务不认该参数时自动去掉重试
                    </p>
                  </div>
                  <div>
                    <p className="mb-1 text-xs text-zinc-400">API Key</p>
                    <div className="relative">
                      <input
                        value={d.api_key}
                        onChange={(e) =>
                          patch(d.id, {
                            api_key:
                              d.api_key === KEY_MASK
                                ? e.target.value.replace(KEY_MASK, "") // 掩码态输入 = 覆盖
                                : e.target.value,
                          })
                        }
                        placeholder="sk-…"
                        type={showKey[d.id] ? "text" : "password"}
                        className={`${inputRow} pr-10`}
                      />
                      {d.api_key === KEY_MASK ? (
                        /* 已保存的 Key 不回传浏览器（字段值是掩码），eye 在掩码态切换
                           password/text 显示的都是圆点字符——无意义，换成「已保存」徽标 */
                        <span
                          title="已保存的 Key 不回显；重新输入即可覆盖"
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400"
                        >
                          已保存
                        </span>
                      ) : (
                        <button
                          onClick={() => setShowKey((s) => ({ ...s, [d.id]: !s[d.id] }))}
                          title={showKey[d.id] ? "隐藏" : "显示"}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-zinc-300 hover:text-zinc-500 dark:text-zinc-600 dark:hover:text-zinc-400"
                        >
                          {showKey[d.id] ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                        </button>
                      )}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1 text-xs text-zinc-400">模型列表</p>
                    <div className="space-y-1.5">
                      {d.models.map((r, i) => (
                        <div key={i} className="flex items-center gap-1.5">
                          <input
                            value={r.name}
                            onChange={(e) =>
                              patch(d.id, {
                                models: d.models.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                              })
                            }
                            placeholder="model-name"
                            className={`${inputCls} min-w-0 flex-1`}
                          />
                          <input
                            value={r.label}
                            onChange={(e) =>
                              patch(d.id, {
                                models: d.models.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)),
                              })
                            }
                            placeholder="展示名称（可选）"
                            className={`${inputCls} w-28 shrink-0 text-xs`}
                          />
                          <button
                            onClick={() => patch(d.id, { models: d.models.filter((_, j) => j !== i) })}
                            title="移除"
                            className="shrink-0 rounded-lg p-2 text-zinc-300 transition-colors hover:bg-red-50 hover:text-red-500 dark:text-zinc-600 dark:hover:bg-red-950"
                          >
                            <XIcon size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                    <button
                      onClick={() => patch(d.id, { models: [...d.models, { name: "", label: "" }] })}
                      className="mt-1.5 flex items-center gap-1 text-xs text-emerald-600 hover:text-emerald-700 dark:text-emerald-400"
                    >
                      <PlusIcon size={12} /> 添加模型
                    </button>
                  </div>
                </div>

                {/* 底部：测试连接 + 删除同行（尾部）；结果独立一行，长错误换行不溢出 */}
                <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                  <button
                    onClick={() => onTest(d.id)}
                    disabled={testing === d.id}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/70 px-3 py-1.5 text-xs text-emerald-600 hover:bg-emerald-50 disabled:opacity-50 dark:hover:bg-emerald-950"
                  >
                    <ZapIcon size={13} />
                    {testing === d.id ? "测试中…" : "测试连接"}
                  </button>
                  <button
                    onClick={() => setConfirmDelete(d.id)}
                    title="删除"
                    className="flex shrink-0 items-center gap-1 rounded-lg border border-red-400/60 px-3 py-1.5 text-xs text-red-500 hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-950"
                  >
                    <TrashIcon size={13} /> 删除
                  </button>
                  {tr && (
                    <p className={`w-full break-words text-xs ${tr.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-500"}`}>
                      {tr.msg}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
          {drafts.length === 0 && (
            <p className="py-6 text-center text-sm text-zinc-400">还没有配置，点右上角「添加」</p>
          )}
        </div>

        <ConfirmDialog
          open={leaveAiAsk}
          title="有未保存的修改"
          message="AI Provider 的改动尚未保存，离开将丢失。"
          confirmText="直接离开"
          onConfirm={() => {
            setLeaveAiAsk(false);
            setSub(null);
          }}
          onCancel={() => setLeaveAiAsk(false)}
        />

        <ConfirmDialog
          open={confirmDelete !== null}
          title="删除这个 AI Provider？"
          message="删除并保存后该配置不可恢复（API Key 需重新填写）。"
          onConfirm={() => {
            setDrafts((ds) => ds.filter((x) => x.id !== confirmDelete));
            setConfirmDelete(null);
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      </div>
    );
  }

  // ---- 二级页：AI 词典 ----
  if (sub === "userdict") {
    return <UserDictPage onBack={() => setSub(null)} />;
  }

  // ---- 二级页：语言管理 ----
  if (sub === "languages") {
    return <LanguagesPage onBack={() => setSub(null)} curLang={curLang} />;
  }

  // ---- 二级页：语音引擎 ----
  if (sub === "tts") {
    return (
      <Suspense fallback={<SubPageFallback />}>
        <TtsView onBack={() => setSub(null)} />
      </Suspense>
    );
  }

  // ---- 二级页：AI 提示词 ----
  if (sub === "prompts") {
    return (
      <Suspense fallback={<SubPageFallback />}>
        <PromptsView onBack={() => setSub(null)} />
      </Suspense>
    );
  }

  // ---- 二级页：词典 ----
  if (sub === "packs") {
    return (
      <div className="mx-auto max-w-2xl p-4">
        <SubHeader title="词典" onBack={() => setSub(null)} />
        <div className="mt-3">
          <Suspense fallback={<SubPageFallback />}>
            <PacksView />
          </Suspense>
        </div>
      </div>
    );
  }

  // ---- 二级页：关于 ----
  if (sub === "about") {
    return (
      <div className="mx-auto max-w-2xl p-4">
        <SubHeader title="关于" onBack={() => setSub(null)} />

        <div className="mt-4 podic-card rounded-2xl bg-white/85 p-4 dark:bg-zinc-900/80">
          <div className="flex items-center justify-between">
            <span className="text-sm">Podic 词典</span>
            <span className="text-xs text-zinc-400">版本 v{__APP_VERSION__}</span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">
            英 / 法 / 日 ↔ 中文开源词典。离线词典包 + 可自配 LLM 的 AI 能力（讲解 / 例句 / 翻译 / 兜底）。
          </p>
        </div>

        <section className="mt-4 rounded-2xl border border-zinc-200 bg-white p-4 text-sm dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="font-medium">数据来源与致谢</h2>
          <ul className="mt-2 space-y-1 text-zinc-500">
            {sources.map((s) => (
              <li key={s.name}>
                {s.name}（{s.license}）—{" "}
                <a href={s.url} target="_blank" rel="noreferrer" className="text-emerald-600 hover:underline dark:text-emerald-400">
                  {s.url}
                </a>
              </li>
            ))}
            {sources.length === 0 && <li>未安装词典包</li>}
          </ul>
        </section>
      </div>
    );
  }

  // ---- 主页面 ----
  return (
    <div className="mx-auto max-w-2xl px-4 py-5">
      <h1 className="font-dict text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">设置</h1>
      <div className="mt-3">
        <SettingsSearch setSub={setSub} />
      </div>

      {/* 外观与交互 */}
      <p className="eyebrow mt-5 px-1 text-zinc-400 dark:text-zinc-500">外观与交互</p>
      <section className="podic-surface mt-2 space-y-4 rounded-2xl bg-white/88 p-4 backdrop-blur dark:bg-zinc-900/80">
        <div id="set-theme">
          <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">色彩模式</h2>
          <div className="mt-2">
            <Seg value={theme} options={THEME_OPTS} onChange={setTheme} />
          </div>
        </div>
        <div id="set-font">
          <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">页面字体大小</h2>
          <div className="mt-2">
            <Seg value={fontScale} options={FONT_OPTS} onChange={setFontScale} />
          </div>
        </div>
        <div id="set-hand">
          <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">操作手性</h2>
          <p className="mt-0.5 text-xs text-zinc-400 dark:text-zinc-500">按钮与高频入口靠哪一侧（「查词」tab 始终居中，其余按手性左右分布）</p>
          <div className="mt-2">
            <Seg value={hand} options={HAND_OPTS} onChange={setHand} />
          </div>
        </div>
      </section>

      {/* 智能辅助 */}
      <p className="eyebrow mt-5 px-1 text-zinc-400 dark:text-zinc-500">智能辅助</p>
      <section className="podic-surface mt-2 rounded-2xl bg-white/88 p-4 backdrop-blur dark:bg-zinc-900/80" id="set-auto">
        <div>
          <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">词典未命中时 AI 补全</h2>
          <p className="mt-0.5 text-xs text-zinc-400 dark:text-zinc-500">
            自动：查不到的词立即调 AI 生成释义并存入 AI 词典；手动：结果页出现「AI 补全」按钮，点了才请求
          </p>
          <div className="mt-2">
            <Seg
              value={autoComplete ? "auto" : "manual"}
              options={[
                { id: "auto", label: "自动" },
                { id: "manual", label: "手动" },
              ]}
              onChange={(v) => setAutoComplete(v === "auto")}
            />
          </div>
        </div>
      </section>
      <section className="mt-2.5 space-y-2">
        <Row
          label="AI Provider"
          hint={providers.length > 0 ? `${providers.length} 个` : "未配置"}
          onClick={() => setSub("ai")}
        />
        <Row label="AI 词典" hint="阅读补录的词条" onClick={() => setSub("userdict")} />
        <Row label="AI 提示词" hint="查看 · 修改 · 还原各任务提示词" onClick={() => setSub("prompts")} />
      </section>

      {/* 词库、语音与关于 */}
      <p className="eyebrow mt-5 px-1 text-zinc-400 dark:text-zinc-500">词库与系统</p>
      <section className="mt-2 space-y-2">
        <Row
          label="语言"
          hint={`${languages.find((l) => l.code === curLang)?.name ?? curLang} · 添加任意语言`}
          onClick={() => setSub("languages")}
        />
        <Row label="词典包管理" hint="导入 · 更新 · 卸载" onClick={() => setSub("packs")} />
        <Row label="语音引擎" hint="离线发音模型 · 下载 · 试听" onClick={() => setSub("tts")} />
        <Row label="创建词典包" hint="LLM 批量生成 · 打包 · 导入教程" onClick={() => openExternal(PACK_GUID_URL)} />
        <Row label="关于 / 数据来源" onClick={() => setSub("about")} />
      </section>
    </div>
  );
}
