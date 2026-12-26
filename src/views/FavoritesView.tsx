import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listFavorites, removeFavorite, type Favorite } from "../api";
import { useSettings } from "../SettingsContext";
import { langDisplayName } from "../langNames";
import PracticePanel from "../components/practice/PracticePanel";
import VocabularyTestPanel from "../components/practice/VocabularyTestPanel";
import { SearchIcon, TrashIcon } from "../components/icons";
import { MASTERY_LABELS } from "../lib/practice";

export type FavoritesSub = "practice" | "vocab-test" | null;

export default function FavoritesView({
  active,
  onOpenWord,
  sub,
  setSub,
}: {
  active: boolean;
  onOpenWord: (word: string, lang: string) => void;
  sub: FavoritesSub;
  setSub: (s: FavoritesSub) => void;
}) {
  const { languages } = useSettings();
  const langName = (code: string) => {
    const l = languages.find((x) => x.code === code);
    return l?.short?.trim() || l?.name.slice(0, 1) || langDisplayName(code).slice(0, 1);
  };
  const [items, setItems] = useState<Favorite[]>([]);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [langFilter, setLangFilter] = useState<string>("all");
  const [masteryFilter, setMasteryFilter] = useState<number>(0); // 0 = 全部等级

  const refresh = useCallback(async () => {
    try {
      setItems(await listFavorites());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  // tab 常驻挂载：切到本页时刷新（收藏后进来能看到新词）
  useEffect(() => {
    if (active) refresh();
  }, [active, refresh]);

  const onRemove = async (id: number) => {
    try {
      await removeFavorite(id);
    } catch {
      // 离线/服务不可达时静默，下次刷新还能看到
    }
    await refresh();
  };

  // 练习判分回调：就地更新该词熟练度（列表不整页刷新，避免答题页背后跳动）
  const onLevelChange = useCallback((id: number, mastery: number) => {
    setItems((prev) => prev.map((f) => (f.id === id ? { ...f, mastery } : f)));
  }, []);

  // 变音折叠匹配：éleveur 也能被 "elev" 搜到
  const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  // 生词本可能上千条：语言列表、各熟练度计数、过滤结果都按输入用一次 memo 算完，
  // 避免每次输入（或任意一次父级重渲染）反复全量遍历。
  const langs = useMemo(() => [...new Set(items.map((i) => i.lang))], [items]);
  const masteryCounts = useMemo(() => {
    const counts = [0, 0, 0, 0]; // 索引 0..3 对应熟练度 1..4
    for (const f of items) {
      if (langFilter !== "all" && f.lang !== langFilter) continue;
      if (f.mastery >= 1 && f.mastery <= 4) counts[f.mastery - 1] += 1;
    }
    return counts;
  }, [items, langFilter]);
  const masteryTotal = masteryCounts.reduce((a, b) => a + b, 0);
  const shown = useMemo(() => {
    const needle = q.trim() ? fold(q) : "";
    return items.filter(
      (f) =>
        (langFilter === "all" || f.lang === langFilter) &&
        (masteryFilter === 0 || f.mastery === masteryFilter) &&
        (!needle || fold(f.headword).includes(needle)),
    );
  }, [items, langFilter, masteryFilter, q]);

  // 「测验」下拉：练习生词 + 单词量测试 收在一个入口（验收反馈：别占一排大按钮）
  const [quizOpen, setQuizOpen] = useState(false);
  const quizBoxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (quizBoxRef.current && !quizBoxRef.current.contains(e.target as Node)) setQuizOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  const masteryBarColors = [
    "bg-amber-300 dark:bg-amber-600/80",
    "bg-amber-500 dark:bg-amber-500",
    "bg-emerald-400 dark:bg-emerald-500",
    "bg-emerald-600 dark:bg-emerald-400",
  ];

  return (
    <div className="mx-auto max-w-2xl px-4 py-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-dict text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">生词本</h1>
          {items.length > 0 && (
            <p className="mt-0.5 text-xs text-zinc-400 dark:text-zinc-500">共收藏 {items.length} 个词条</p>
          )}
        </div>
        <div ref={quizBoxRef} className="relative">
          <button
            onClick={() => setQuizOpen((v) => !v)}
            className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            测验 ▾
          </button>
          {quizOpen && (
            <div className="podic-card absolute right-0 top-full z-10 mt-2 w-40 overflow-hidden rounded-2xl bg-white/95 py-1 backdrop-blur-md dark:bg-zinc-900/95">
              <button
                onClick={() => { setQuizOpen(false); setSub("practice"); }}
                disabled={items.length === 0}
                className="block w-full px-4 py-2.5 text-left text-sm text-zinc-700 transition-colors hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-emerald-950/40"
              >
                练习生词
              </button>
              <button
                onClick={() => { setQuizOpen(false); setSub("vocab-test"); }}
                className="block w-full px-4 py-2.5 text-left text-sm text-zinc-700 transition-colors hover:bg-emerald-50 dark:text-zinc-200 dark:hover:bg-emerald-950/40"
              >
                单词量测试
              </button>
            </div>
          )}
        </div>
      </div>

      {items.length > 0 && (
        <div className="podic-surface mt-4 space-y-3 rounded-2xl bg-white/85 p-3.5 backdrop-blur dark:bg-zinc-900/80">
          {/* 熟练度分布微条 */}
          {masteryTotal > 0 && (
            <div className="space-y-1.5">
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                {masteryCounts.map((c, idx) =>
                  c > 0 ? (
                    <div
                      key={idx}
                      style={{ width: `${(c / masteryTotal) * 100}%` }}
                      title={`${MASTERY_LABELS[idx + 1]}：${c}`}
                      className={`${masteryBarColors[idx]} transition-all duration-300`}
                    />
                  ) : null,
                )}
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-400 dark:text-zinc-500">
                {[1, 2, 3, 4].map((m, idx) => (
                  <span key={m} className="inline-flex items-center gap-1">
                    <span className={`inline-block h-1.5 w-1.5 rounded-full ${masteryBarColors[idx]}`} />
                    {MASTERY_LABELS[m]} {masteryCounts[idx]}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="relative flex items-center">
            <SearchIcon size={15} className="pointer-events-none absolute left-3 text-zinc-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="过滤生词…"
              className="w-full rounded-xl border border-zinc-200/80 bg-zinc-50/70 py-2 pl-9 pr-3 text-sm outline-none transition-colors focus:border-emerald-400 focus:bg-white dark:border-zinc-700/80 dark:bg-zinc-950/60 dark:focus:border-emerald-600 dark:focus:bg-zinc-950"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {langs.length > 1 ? (
              <div className="flex flex-wrap gap-1.5">
                {["all", ...langs].map((l) => (
                  <button
                    key={l}
                    onClick={() => setLangFilter(l)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                      langFilter === l
                        ? "bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950"
                        : "border border-zinc-200/80 bg-white/80 text-zinc-500 hover:border-emerald-300 hover:text-emerald-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-emerald-700 dark:hover:text-emerald-400"
                    }`}
                  >
                    {l === "all" ? "全部" : langName(l)}
                  </button>
                ))}
              </div>
            ) : (
              <span className="text-xs text-zinc-400 dark:text-zinc-500">按熟练度筛选</span>
            )}
            <MasteryDropdown value={masteryFilter} counts={masteryCounts} onChange={setMasteryFilter} />
          </div>
        </div>
      )}

      {error && <p className="mt-3 text-sm text-red-500 dark:text-red-400">{error}</p>}

      <div className="mt-4 space-y-2.5">
        {items.length === 0 && (
          <p className="rounded-2xl border border-dashed border-zinc-300 bg-white/50 p-8 text-center text-sm text-zinc-400 dark:border-zinc-700 dark:bg-zinc-900/40">
            还没有收藏。查词时点 ★ 收藏生词。
          </p>
        )}
        {items.length > 0 && shown.length === 0 && (
          <p className="rounded-2xl border border-dashed border-zinc-300 bg-white/50 p-8 text-center text-sm text-zinc-400 dark:border-zinc-700 dark:bg-zinc-900/40">
            没有匹配的生词
          </p>
        )}
        {shown.map((f) => (
          <div
            key={f.id}
            className="podic-card flex items-center justify-between gap-3 rounded-2xl bg-white/88 px-4 py-3.5 backdrop-blur dark:bg-zinc-900/80"
          >
            <button
              onClick={() => onOpenWord(f.headword, f.lang)}
              className="min-w-0 flex-1 text-left"
              title="去查词"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                  {langName(f.lang)}
                </span>
                <span className="font-dict text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                  {f.headword}
                </span>
                <span
                  title={`熟练度：${MASTERY_LABELS[f.mastery]}`}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    f.mastery >= 3
                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300"
                      : "bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300"
                  }`}
                >
                  {MASTERY_LABELS[f.mastery]}
                </span>
              </div>
              <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">收藏于 {f.created_at.slice(0, 10)}</p>
            </button>
            <button
              onClick={() => onRemove(f.id)}
              title="从生词本移除"
              aria-label={`移除 ${f.headword}`}
              className="shrink-0 rounded-xl p-2 text-zinc-300 transition-colors hover:bg-red-50 hover:text-red-500 dark:text-zinc-600 dark:hover:bg-red-950/60 dark:hover:text-red-400"
            >
              <TrashIcon size={16} />
            </button>
          </div>
        ))}
      </div>

      {/* 练习 / 单词量测试全屏面板（active 由 App 的 display 切换控制显隐） */}
      {sub === "practice" && (
        <PracticePanel
          items={items}
          defaultLang={langFilter === "all" ? "" : langFilter}
          onLevelChange={onLevelChange}
          onClose={() => setSub(null)}
        />
      )}
      {sub === "vocab-test" && <VocabularyTestPanel onClose={() => setSub(null)} />}
    </div>
  );
}

/** 熟练度筛选下拉：自绘菜单（与「测验」下拉同款式）；0=全部等级，数量为 0 的等级置灰 */
function MasteryDropdown({ value, counts, onChange }: {
  value: number;
  counts: number[];
  onChange: (v: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);
  const total = counts.reduce((a, b) => a + b, 0);
  const itemCls = (active: boolean) =>
    `block w-full px-4 py-2.5 text-left text-sm transition-colors ${
      active
        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400"
        : "text-zinc-700 hover:bg-emerald-50 dark:text-zinc-200 dark:hover:bg-emerald-950/40"
    } disabled:cursor-not-allowed disabled:opacity-40`;
  return (
    <div ref={boxRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-3.5 py-1.5 text-sm text-zinc-600 transition-colors hover:border-emerald-300 hover:text-emerald-600 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-emerald-700 dark:hover:text-emerald-400"
      >
        {value === 0 ? `全部等级（${total}）` : `${MASTERY_LABELS[value]}（${counts[value - 1]}）`}
        <svg
          viewBox="0 0 24 24"
          width={14}
          height={14}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          aria-hidden
          className={`transition-transform ${open ? "rotate-180" : ""}`}
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-10 mt-1 w-40 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
          <button onClick={() => { setOpen(false); onChange(0); }} className={itemCls(value === 0)}>
            全部等级（{total}）
          </button>
          {[1, 2, 3, 4].map((m) => (
            <button
              key={m}
              disabled={counts[m - 1] === 0}
              onClick={() => { setOpen(false); onChange(m); }}
              className={itemCls(value === m)}
            >
              {MASTERY_LABELS[m]}（{counts[m - 1]}）
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
