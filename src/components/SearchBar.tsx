import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { suggest } from "../api";
import { getHistory, type HistoryItem } from "../history";
import type { Lang, SuggestItem } from "../types";
import { ClockIcon, SearchIcon, XIcon } from "./icons";
import { useSettings } from "../SettingsContext";


export default function SearchBar({
  langs,
  onSearch,
  onClear,
  focusSeq = 0,
}: {
  langs: string;
  /** exact=true 精确查询（候选选定/历史点击）：只出该词词条，不做前缀/模糊扩散 */
  onSearch: (q: string, lang?: Lang, exact?: boolean) => void;
  /** 一键清空后通知父级重置结果区（回到空态） */
  onClear?: () => void;
  /** 外部请求聚焦输入框的序号（顶栏点语言跳查词）：每次变化聚焦一次 */
  focusSeq?: number;
}) {
  const { languages } = useSettings();
  const langName = (code: string) => {
    const l = languages.find((x) => x.code === code);
    return (l?.short?.trim() || l?.name.slice(0, 1) || code) as string;
  };
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<SuggestItem[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const seq = useRef(0); // 竞态防护：响应回来时输入已变则丢弃
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  // 顶栏点语言切到查词：等父级把视图切到可见后（effect 在 commit 之后跑）再聚焦
  useEffect(() => {
    if (focusSeq) inputRef.current?.focus();
  }, [focusSeq]);

  // 最近查询里前缀匹配当前输入的条目（保留在联想前面）
  const matchedHistory = useCallback(
    (v: string) => {
      const p = v.trim().toLowerCase();
      if (!p) return [];
      return history.filter(
        (h) => h.headword.toLowerCase().startsWith(p) || h.q.toLowerCase().startsWith(p),
      );
    },
    [history],
  );

  const onChange = (v: string) => {
    setQuery(v);
    window.clearTimeout(timer.current);
    if (!v.trim()) {
      setItems([]);
      setHistory(getHistory());
      setOpen(true); // 清空输入回到最近查询
      return;
    }
    timer.current = window.setTimeout(async () => {
      const hist = matchedHistory(v);
      const mine = ++seq.current;
      try {
        const r = await suggest(v, langs);
        if (mine !== seq.current) return; // 慢网络的旧响应不覆盖新输入
        setItems(r);
        setOpen(r.length > 0 || hist.length > 0);
      } catch {
        if (mine !== seq.current) return;
        setItems([]);
        setOpen(hist.length > 0);
      }
    }, 200);
  };

  const go = (q: string, lang?: Lang, exact = false) => {
    window.clearTimeout(timer.current); // 取消未触发的联想请求，避免下拉在回车后又弹开
    setOpen(false);
    (document.activeElement as HTMLElement | null)?.blur(); // 收起手机键盘
    setQuery(q);
    onSearch(q, lang, exact);
  };

  // 一键清空：作废在途联想 + 复用 onChange("") 的五项重置 + 通知父级清结果区，焦点留在输入框
  const clear = () => {
    ++seq.current;
    onChange("");
    onClear?.();
    inputRef.current?.focus();
  };

  // 渲染期派生值：每次按键都会重渲染，命中过滤不能反复全量遍历。
  // histShown 由 history/query 决定；sugShown 再去重并被 histShown 过滤。
  const histShown = useMemo(() => {
    const prefix = query.trim().toLowerCase();
    return prefix ? matchedHistory(query).slice(0, 3) : history.slice(0, 10);
  }, [query, history, matchedHistory]);

  const sugShown = useMemo(() => {
    if (!items.length) return items;
    const seen = new Set(histShown.map((h) => h.headword));
    return items.filter((it) => !seen.has(it.headword));
  }, [items, histShown]);

  return (
    <div ref={boxRef} className="relative">
      <div className="podic-surface relative flex items-center rounded-2xl bg-white/90 transition-all duration-200 focus-within:border-emerald-500/70 focus-within:bg-white focus-within:shadow-[0_0_0_4px_rgb(191_58_24/0.1)] dark:bg-zinc-900/85 dark:focus-within:border-emerald-400/70 dark:focus-within:bg-zinc-900 dark:focus-within:shadow-[0_0_0_4px_rgb(221_111_69/0.14)]">
        <SearchIcon
          size={19}
          className="pointer-events-none ml-4 shrink-0 text-zinc-400 dark:text-zinc-500"
        />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // 输入法组合中的回车是「上屏」不是「搜索」：组合期间 React 不回写
            // state，query 还是旧值，此时 setState 会与 IME 待提交文本打架，
            // 上屏后内容翻倍（bonjourbonjour）。Safari 上屏后的首键只有
            // keyCode=229 可辨，两个条件都要查
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) go(query);
          }}
          onFocus={() => {
            setHistory(getHistory());
            setOpen(true);
          }}
          placeholder="查一个词，或输入中文反查…"
          className="font-dict w-full border-0 bg-transparent py-3.5 pl-3 pr-11 text-xl tracking-tight text-zinc-900 outline-none placeholder:font-sans placeholder:text-base placeholder:text-zinc-400 dark:text-zinc-50 dark:placeholder:text-zinc-500"
        />
        {query && (
          <button
            onClick={clear}
            title="清空"
            aria-label="清空输入"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
          >
            <XIcon size={15} />
          </button>
        )}
      </div>
      {(histShown.length > 0 || sugShown.length > 0) && (
        <ul
          className="podic-card absolute z-20 mt-2 w-full overflow-hidden rounded-2xl bg-white/95 py-1 backdrop-blur-md
                     divide-y divide-zinc-100/80 dark:bg-zinc-900/95 dark:divide-zinc-800/70"
          style={{ display: open ? undefined : "none" }}
        >
          {histShown.map((h) => (
            <li key={`h-${h.lang}-${h.q}`}>
              <button
                onClick={() => go(h.headword, h.lang as Lang, true)}
                title={h.gloss}
                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-emerald-50/75 dark:hover:bg-emerald-950/40"
              >
                <ClockIcon size={14} className="shrink-0 text-zinc-300 dark:text-zinc-600" />
                <span className="font-dict text-base text-zinc-900 dark:text-zinc-100">{h.headword}</span>
                <span className="rounded-md border border-zinc-200/80 bg-zinc-50 px-1.5 py-0.5 text-[11px] leading-none text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
                  {langName(h.lang)}
                </span>
                <span className="ml-auto max-w-[45%] truncate text-xs text-zinc-400 dark:text-zinc-500">{h.gloss}</span>
              </button>
            </li>
          ))}
          {sugShown.map((it) => (
            <li key={`s-${it.lang}-${it.headword}`}>
              <button
                onClick={() => go(it.headword, undefined, true)}
                title={it.gloss}
                className="flex w-full items-baseline gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-emerald-50/75 dark:hover:bg-emerald-950/40"
              >
                <span className="font-dict text-base text-zinc-900 dark:text-zinc-100">{it.headword}</span>
                {it.reading && <span className="shrink-0 text-xs text-zinc-400">{it.reading}</span>}
                {it.gloss && (
                  <span className="ml-auto max-w-[45%] truncate text-xs text-zinc-400 dark:text-zinc-500">{it.gloss}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
