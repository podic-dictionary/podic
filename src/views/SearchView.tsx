import { useCallback, useEffect, useRef, useState } from "react";
import { lookup, reverse } from "../api";
import { addHistory } from "../history";
import AiCompleteBar from "../components/AiCompleteBar";
import EntryCard from "../components/EntryCard";
import FallbackCard from "../components/FallbackCard";
import SearchBar from "../components/SearchBar";
import type { Entry, Lang } from "../types";

export default function SearchView({ lang, onLangChange, focusSeq }: {
  lang: Lang;
  onLangChange: (l: Lang) => void;
  /** 顶栏点语言跳查词时递增，传给输入框聚焦 */
  focusSeq?: number;
}) {
  const [results, setResults] = useState<Entry[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // 当前结果是否允许 AI 自动补全（用户主动查词才允许；切语言自动重查/AI 入库后的
  // 重查不允许——后者曾与 FallbackCard 卸载重挂组成回路，结果区反复闪烁）
  const [aiAutoAllowed, setAiAutoAllowed] = useState(true);
  // 结果是用哪个语言查到的。切语言后首轮渲染时 lang 已变、结果还是旧语言的，
  // FallbackCard 的自动补全 effect 比 [lang] 重查 effect 先跑，会把旧语言下
  // 「词形可用」的查询直接发给新语言的 AI——allowAuto 里比对 resultLang 挡住
  const [resultLang, setResultLang] = useState<Lang>(lang);
  // 已自动补全过的查询键：FallbackCard 随 loading 卸载重挂，键必须由父级持有
  const autoTried = useRef(new Set<string>());
  const reqSeq = useRef(0); // 主查询竞态防护：慢响应/清空/切语言后旧请求不得写状态
  // 跨语言转交的查询来源（点生词本词条等用户主动行为）：[lang] effect 重查时用它
  // 还原 user 语义，用完复位；普通的语言切换保持 auto
  const pendingOrigin = useRef<"user" | "auto">("auto");

  // 切语言：输入框有内容就用新语言重查，否则清空结果
  useEffect(() => {
    if (query.trim()) {
      const origin = pendingOrigin.current;
      pendingOrigin.current = "auto";
      onSearch(query, undefined, false, origin);
    } else {
      setResults(null);
      setError("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  const onSearch = useCallback(
    async (q: string, l?: Lang, exact = false, origin: "user" | "auto" = "user") => {
      if (!q.trim()) return;
      // 点了别的语言的历史词条：切语言后由 [lang] effect 用新语言重查
      if (l && l !== lang) {
        pendingOrigin.current = origin; // 用户主动点的词，切过去仍算主动查询
        setQuery(q);
        onLangChange(l);
        return;
      }
      const mine = ++reqSeq.current;
      setAiAutoAllowed(origin === "user");
      setLoading(true);
      setQuery(q);
      setError("");
      try {
        // 路由：日语及新注册语言先走正向（假名/汉字/user_dict 表记都在正向路径里，
        // 无包语言的 AI 补录词条只有正向能命中），空且含汉字再反查兜底；
        // en/fr 保持旧行为：含汉字直接中文反查。
        // exact（候选选定/历史点击）：只查该词，跳过前缀/模糊扩散
        const hasKanji = /[一-鿿]/.test(q);
        const forwardFirst = lang === "ja" || !["en", "fr"].includes(lang);
        let items: Entry[];
        if (exact) {
          items = await lookup(q, lang, 20, true);
        } else if (forwardFirst) {
          items = await lookup(q, lang);
          if (items.length === 0 && hasKanji) items = await reverse(q, lang);
        } else {
          items = hasKanji ? await reverse(q, lang) : await lookup(q, lang);
        }
        if (mine !== reqSeq.current) return; // 期间已切查询/清空/切语言：丢弃
        setResults(items);
        setResultLang(lang);
        // 有结果的查询记入历史（词头 + 首条释义摘要）
        if (items.length > 0) {
          const first = items[0];
          const gloss = (first.senses?.find((s) => s.zh)?.zh ?? "").slice(0, 40);
          addHistory({ lang, q, headword: first.headword, gloss, ts: Date.now() });
        }
      } catch (e) {
        if (mine !== reqSeq.current) return;
        setError(e instanceof Error ? e.message : String(e));
        setResults(null);
      } finally {
        if (mine === reqSeq.current) setLoading(false);
      }
    },
    [lang, onLangChange],
  );

  // AI 入库后的重查统一走「最新闭包 + 当前查询」：FallbackCard/AiCompleteBar 卸载后
  // 迟到的完成回调握着的是旧 onSearch（旧 lang/query 闭包），直接调会把过期查询拉
  // 回界面——经 ref 取最新实现即可，requery 身份稳定也不引起子卡多余重渲染
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;
  const queryRef = useRef(query);
  queryRef.current = query;
  const requery = useCallback(() => {
    onSearchRef.current(queryRef.current, undefined, false, "auto");
  }, []);

  // 其他视图发起的查词（如生词本点词）：切语言逻辑由 onSearch 内部处理
  useEffect(() => {
    const onExternal = (e: Event) => {
      const { q, lang: l } = (e as CustomEvent<{ q: string; lang?: Lang }>).detail;
      if (q) onSearch(q, l);
    };
    window.addEventListener("podic:search", onExternal);
    // 返回键从词条详情退回：清查询回到空查词页（App 的词条条目被消费时派发）
    const onClose = () => {
      ++reqSeq.current; // 作废在途查询，旧结果不得在清空后回填
      setLoading(false);
      setResults(null);
      setError("");
      setQuery("");
    };
    window.addEventListener("podic:close-word", onClose);
    return () => {
      window.removeEventListener("podic:search", onExternal);
      window.removeEventListener("podic:close-word", onClose);
    };
  }, [onSearch]);

  // 精确命中 = 包内 exact / 日语读音 reading（假名是词的读法，同音多词条是常态）/
  // AI 补录 user；form（屈折表指向词根）不算——查询词没有独立词条时才给 AI 补全入口
  const hasExact = results?.some((e) => e.matched_by === "exact" || e.matched_by === "reading" || e.matched_by === "user") ?? false;
  // 读音匹配组：日语假名查词的第一条 reading 结果前给分组标签（同音词都在这组）
  const firstReading = results?.findIndex((e) => e.matched_by === "reading") ?? -1;

  return (
    <div className="mx-auto max-w-2xl px-4 py-5 sm:py-6">
      <SearchBar
        langs={lang}
        focusSeq={focusSeq}
        onSearch={onSearch}
        onClear={() => {
          ++reqSeq.current; // 作废在途主查询，旧结果不得在清空后回填
          setLoading(false);
          setResults(null);
          setError("");
          setQuery("");
        }}
      />

      <div className="mt-6 space-y-5">
        {/* 空态落款：竖排「拾字为舟」+ 小印 */}
        {results === null && !query.trim() && !loading && !error && (
          <div className="podic-enter flex flex-col items-center pt-14">
            <div className="motto-col text-2xl">
              <span>拾</span>
              <span>字</span>
              <span>为</span>
              <span>舟</span>
              <span
                className="seal mt-4"
                style={{ width: "1.75rem", height: "1.75rem", fontSize: "1rem", borderRadius: "0.35rem" }}
                aria-hidden
              >
                典
              </span>
            </div>
            <p className="mt-8 text-xs tracking-wide text-zinc-400 dark:text-zinc-500">
              支持精确查询、屈折还原与中文反查
            </p>
          </div>
        )}
        {loading && (
          <div className="podic-surface animate-pulse space-y-3 rounded-2xl bg-white/75 p-5 dark:bg-zinc-900/70">
            <div className="h-7 w-40 rounded-lg bg-zinc-200/80 dark:bg-zinc-800" />
            <div className="flex gap-2">
              <div className="h-5 w-20 rounded-full bg-zinc-200/70 dark:bg-zinc-800/80" />
              <div className="h-5 w-12 rounded-md bg-zinc-200/60 dark:bg-zinc-800/70" />
            </div>
            <div className="space-y-2 pt-2">
              <div className="h-4 w-full rounded bg-zinc-200/60 dark:bg-zinc-800/70" />
              <div className="h-4 w-3/4 rounded bg-zinc-200/50 dark:bg-zinc-800/60" />
            </div>
          </div>
        )}
        {error && (
          <p className="rounded-xl border border-red-200/80 bg-red-50/70 px-4 py-3 text-sm text-red-600 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-400">
            {error}
          </p>
        )}
        {results !== null && results.length === 0 && !loading && (
          <FallbackCard
            query={query}
            lang={lang}
            allowAuto={aiAutoAllowed && resultLang === lang}
            triedRef={autoTried}
            onSaved={requery}
          />
        )}
        {!loading && !error && results !== null && results.length > 0 && !hasExact && (
          <AiCompleteBar query={query} lang={lang} onSaved={requery} />
        )}
        {results?.map((e, i) => (
          <div key={`${e.lang}-${e.entry_id}-${i}`} className="podic-enter" style={{ animationDelay: `${Math.min(i, 8) * 55}ms` }}>
            {i === firstReading && (
              <p className="mb-3 flex items-center gap-2 text-xs text-zinc-400">
                <span className="inline-block h-px flex-1 bg-zinc-200 dark:bg-zinc-700" aria-hidden />
                读音「{query}」匹配的词条
                <span className="inline-block h-px flex-1 bg-zinc-200 dark:bg-zinc-700" aria-hidden />
              </p>
            )}
            <EntryCard entry={e} autoExamples={i < 2} />
          </div>
        ))}
      </div>
    </div>
  );
}
