import { useEffect, useRef, useState } from "react";
import {
  addFavorite,
  aiRun,
  examples,
  getOverlay,
  removeFavorite,
  saveOverlay,
  type AiStreamHandle,
} from "../api";
import { useSettings } from "../SettingsContext";
import type { Entry, Sentence } from "../types";
import { GENDER_LABELS, POS_LABELS, RULE_LABELS, TAG_LABELS } from "./labels";
import AiPanel from "./AiPanel";
import SpeakButton from "./SpeakButton";
import { tryParseExamples, type AiExample } from "./aiExamples";
import { entrySummary } from "./entrySummary";

function Ipa({ ipa }: { ipa: Entry["ipa"] }) {
  if (!ipa) return null;
  const pill =
    "inline-flex items-center rounded-full bg-emerald-50/85 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200/60 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-800/50";
  if (typeof ipa === "string") {
    return ipa ? <span className={pill}>/{ipa}/</span> : null;
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {ipa.uk && <span className={pill}>英 /{ipa.uk}/</span>}
      {ipa.us && <span className={pill}>美 /{ipa.us}/</span>}
    </span>
  );
}

function Chips({ tags }: { tags: string[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {tags.map((t) => (
        <span
          key={t}
          title={`收录于「${TAG_LABELS[t] ?? t}」考试词表`}
          className="rounded-md border border-zinc-200/80 bg-zinc-50/90 px-2 py-0.5 text-[11px] font-medium text-zinc-500 dark:border-zinc-700/80 dark:bg-zinc-800/80 dark:text-zinc-400"
        >
          {TAG_LABELS[t] ?? t}
        </span>
      ))}
    </div>
  );
}

function Senses({ entry }: { entry: Entry }) {
  const senses = entry.senses ?? [];
  if (senses.length === 0) return <p className="text-sm text-zinc-400">暂无释义</p>;
  return (
    <ol className="space-y-2.5">
      {senses.map((s, i) => (
        <li key={i} className="flex gap-3 text-[15px] leading-relaxed">
          <span className="font-dict mt-0.5 min-w-5 text-right text-xs font-semibold italic leading-6 text-emerald-600/85 dark:text-emerald-400/80">
            {i + 1}.
          </span>
          <div className="min-w-0 flex-1">
            <span className="text-zinc-800 dark:text-zinc-100">{s.zh ?? s.fr ?? "—"}</span>
            {s.en && <span className="ml-2 text-sm text-zinc-400 dark:text-zinc-500">{s.en}</span>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Examples({ entry, auto }: { entry: Entry; auto: boolean }) {
  const [sentences, setSentences] = useState<Sentence[] | null>(null);
  const [expanded, setExpanded] = useState(auto);
  // 词典没例句时在同一位置展示 AI 生成的例句（标注来源）；overlay 已缓存则直接读
  const [aiList, setAiList] = useState<AiExample[] | null>(null);
  const [aiState, setAiState] = useState<"idle" | "running" | "error">("idle");
  const { providers, aiChoice } = useSettings();
  const aiTextRef = useRef("");
  const aiHandleRef = useRef<AiStreamHandle | null>(null);
  const empty = sentences !== null && sentences.length === 0;

  useEffect(() => {
    if (!expanded) return;
    let alive = true;
    examples(entry.lang, entry.entry_id)
      .then((r) => alive && setSentences(r))
      .catch(() => alive && setSentences([]));
    return () => {
      alive = false;
    };
  }, [entry.lang, entry.entry_id, expanded]);

  // 确认词典无例句才查 AI overlay，别给有例句的词条白发请求
  useEffect(() => {
    if (!expanded || !empty) return;
    let alive = true;
    getOverlay(entry.lang, entry.headword)
      .then((r) => {
        if (!alive) return;
        const c = r.overlays?.examples?.content;
        const list = c ? tryParseExamples(c) : null;
        setAiList(list?.length ? list : null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [expanded, empty, entry.lang, entry.headword]);

  // 卸载时取消未完成的生成，避免请求和 setState 落到已卸载组件
  useEffect(() => () => aiHandleRef.current?.cancel(), []);

  const generate = () => {
    if (aiState === "running") return;
    aiTextRef.current = "";
    setAiState("running");
    aiHandleRef.current = aiRun(
      {
        task: "examples",
        text: entry.headword,
        context: entrySummary(entry),
        provider_id: aiChoice.providerId,
        model: aiChoice.model,
      },
      (d) => {
        aiTextRef.current += d;
      },
    );
    aiHandleRef.current.done
      .then(() => {
        const full = aiTextRef.current;
        const list = full.trim() ? tryParseExamples(full) : null;
        if (!list?.length) {
          setAiState("error");
          return;
        }
        setAiList(list);
        setAiState("idle");
        // 落 overlay 缓存：下次查同一个词直接展示，不用再等 AI
        void saveOverlay({
          lang: entry.lang,
          headword: entry.headword,
          kind: "examples",
          content: full,
          model: aiChoice.model,
        }).catch(() => {});
      })
      .catch(() => setAiState("error"));
  };

  // 未展开（前两条之外按需加载）
  if (!expanded) {
    return (
      <button
        onClick={() => setExpanded(true)}
        className="mt-4 text-xs text-zinc-400 transition-colors hover:text-emerald-600 dark:hover:text-emerald-400"
      >
        显示例句
      </button>
    );
  }
  const aiShown = empty ? aiList : null;
  const aiBadge = (
    <span className="ml-1.5 rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-normal text-violet-600 dark:bg-violet-950/60 dark:text-violet-400">
      AI 生成
    </span>
  );
  if (aiShown?.length) {
    return (
      <section className="mt-5 rounded-xl border border-violet-200/70 bg-violet-50/35 p-3.5 dark:border-violet-900/60 dark:bg-violet-950/20">
        <h3 className="eyebrow text-zinc-400 dark:text-zinc-500">
          例句{aiBadge}
        </h3>
        <ul className="mt-2.5 space-y-2.5 border-l-2 border-violet-300/70 pl-3.5 dark:border-violet-700/60">
          {aiShown.map((s, i) => (
            <li key={i}>
              <p className="font-dict text-[15px] leading-relaxed text-zinc-800 dark:text-zinc-100">
                {s.text}
                <SpeakButton text={s.text} lang={entry.lang} />
              </p>
              {s.zh && <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">{s.zh}</p>}
            </li>
          ))}
        </ul>
      </section>
    );
  }
  // 词典没例句：有 AI Provider 时在原位给生成入口，没有就保持原来的不展示
  if (empty) {
    if (providers.length === 0) return null;
    return (
      <section className="mt-4 border-t border-zinc-100 pt-3 dark:border-zinc-800/80">
        <h3 className="eyebrow text-zinc-400">例句</h3>
        <button
          onClick={generate}
          disabled={aiState === "running"}
          className="mt-2 flex items-center gap-1.5 rounded-xl border border-dashed border-violet-300/80 bg-violet-50/30 px-3.5 py-2 text-xs font-medium text-violet-600 transition-colors hover:border-violet-400 hover:bg-violet-50/70 disabled:opacity-60 dark:border-violet-800 dark:bg-violet-950/20 dark:text-violet-400 dark:hover:bg-violet-950/40"
        >
          <span aria-hidden>✦</span>
          {aiState === "running" ? "AI 正在写例句…" : aiState === "error" ? "生成失败，点此重试" : "词典暂无例句，用 AI 生成"}
        </button>
      </section>
    );
  }
  if (!sentences?.length) return null;
  return (
    <section className="mt-5 rounded-xl border border-zinc-200/65 bg-zinc-50/75 p-3.5 dark:border-zinc-800/80 dark:bg-zinc-950/45">
      <h3 className="eyebrow text-zinc-400 dark:text-zinc-500">例句</h3>
      <ul className="mt-2.5 space-y-2.5 border-l-2 border-emerald-300/75 pl-3.5 dark:border-emerald-700/65">
        {sentences.map((s) => (
          <li key={s.id}>
            <p className="font-dict text-[15px] leading-relaxed text-zinc-800 dark:text-zinc-100">
              {s.text}
              <SpeakButton text={s.text} lang={entry.lang} />
            </p>
            {s.translation?.[0] && <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">{s.translation[0]}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function EntryCard({ entry, autoExamples = true }: { entry: Entry; autoExamples?: boolean }) {
  const tags = [...(entry.extra?.tags ?? [])];
  const chips = tags.filter((t) => TAG_LABELS[t] ?? t.length <= 6);
  const rule = entry.rule ? RULE_LABELS[entry.rule] ?? entry.rule : null;
  const [favId, setFavId] = useState<number | null>(null);

  const toggleFav = async () => {
    if (favId !== null) {
      await removeFavorite(favId);
      setFavId(null);
    } else {
      const r = await addFavorite({
        lang: entry.lang,
        headword: entry.headword,
        norm: entry.headword,
        snapshot: { senses: entry.senses, ipa: entry.ipa },
      });
      setFavId(r.id);
    }
  };

  return (
    <article className="podic-surface rounded-2xl bg-white/88 p-5 backdrop-blur-sm sm:p-6 dark:bg-zinc-900/80">
      {/* 头部：词 + 读音 + 词性 + 收藏 */}
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1.5">
            <h2 className="font-dict text-[30px] font-semibold leading-tight tracking-tight text-zinc-900 sm:text-[32px] dark:text-zinc-50">
              {entry.headword}
            </h2>
            {entry.reading && (
              <span className="text-sm font-medium text-zinc-500 dark:text-zinc-400">{entry.reading}</span>
            )}
            <SpeakButton text={entry.headword} lang={entry.lang} />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Ipa ipa={entry.ipa} />
            {entry.pos?.map((p) => (
              <span
                key={p}
                className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300"
              >
                {POS_LABELS[p] ?? p}
              </span>
            ))}
            {entry.gender && (
              <span className="rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-950/70 dark:text-amber-300">
                {GENDER_LABELS[entry.gender] ?? entry.gender}
              </span>
            )}
            {rule && (
              <span className="rounded-md bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700 dark:bg-violet-950/70 dark:text-violet-300">
                {/* 日语读音命中：假名是词的读法不是变形，不写「形式」；促音容错才是变形语义 */}
                {entry.rule === "reading" ? "读音匹配" : `「${entry.headword}」${rule}形式`}
              </span>
            )}
            {entry.extra?.collins ? (
              <span className="ml-0.5 text-xs tracking-wider text-amber-500 dark:text-amber-400" title={`柯林斯 ${entry.extra.collins} 星高频词`}>
                {"★".repeat(entry.extra.collins)}
              </span>
            ) : null}
          </div>
        </div>
        <button
          onClick={toggleFav}
          title={favId !== null ? "取消收藏" : "收藏到生词本"}
          aria-pressed={favId !== null}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border text-base leading-none transition-all ${
            favId !== null
              ? "border-amber-300/80 bg-amber-50 text-amber-500 shadow-xs dark:border-amber-700/70 dark:bg-amber-950/50 dark:text-amber-400"
              : "border-zinc-200/80 bg-zinc-50/70 text-zinc-400 hover:border-amber-300 hover:bg-amber-50/60 hover:text-amber-500 dark:border-zinc-700/80 dark:bg-zinc-800/60 dark:text-zinc-500 dark:hover:border-amber-700 dark:hover:text-amber-400"
          }`}
        >
          ★
        </button>
      </header>

      {/* 释义 */}
      <div className="mt-4 border-t border-zinc-100 pt-4 dark:border-zinc-800/80">
        <Senses entry={entry} />
      </div>

      {/* 标签 */}
      {(chips.length > 0 || entry.extra?.refined || entry.extra?.source === "ai") && (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {chips.length > 0 && <Chips tags={chips} />}
          {entry.extra?.refined && (
            <span className="inline-flex items-center gap-1 rounded-md bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-600 dark:bg-violet-950/60 dark:text-violet-300">
              ✦ AI 精修
            </span>
          )}
          {entry.extra?.source === "ai" && (
            <span className="inline-flex items-center gap-1 rounded-md bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-600 dark:bg-violet-950/60 dark:text-violet-300">
              ✦ AI 词典
            </span>
          )}
        </div>
      )}

      {/* 例句（独立块；词典无例句时原位给 AI 生成入口，生成后标注 AI 生成） */}
      <Examples entry={entry} auto={autoExamples} />

      <AiPanel entry={entry} />
    </article>
  );
}
