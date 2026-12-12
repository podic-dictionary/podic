import { useEffect, useMemo, useRef, useState } from "react";
import { useSettings } from "../SettingsContext";
import { langDisplayName } from "../langNames";
import { useAiStream } from "../hooks/useAiStream";
import ModelPicker from "../components/ModelPicker";
import Markdown from "../components/Markdown";
import { ArrowLeftRightIcon, CopyIcon, XIcon } from "../components/icons";
import { copyText } from "../components/clipboard";



export default function TranslateView() {
  const { providers, aiChoice, setAiChoice, languages } = useSettings();
  // 翻译语言 = auto + 注册语言 ∪ zh（中文是默认目标语，即使未注册也保留）；源含 auto、目标不含
  const langs = useMemo(() => {
    const seen = new Set<string>();
    const reg = languages.filter((l) => {
      if (seen.has(l.code) || l.code === "zh") return false;
      seen.add(l.code);
      return true;
    });
    const zh = [{ id: "zh", label: "中文" }];
    return [
      { id: "auto", label: "自动" },
      ...reg.map((l) => ({ id: l.code, label: l.name })),
      ...zh,
    ];
  }, [languages]);
  const langLabel = (code: string) => langs.find((l) => l.id === code)?.label ?? langDisplayName(code);
  const [from, setFrom] = useState<string>("auto");
  const [to, setTo] = useState<string>("zh");
  const [input, setInput] = useState("");
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null); // 反馈复位定时器：连点时旧定时器不提前清掉新反馈
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { text, running, error, run, cancel } = useAiStream();

  // 新译文开始流式输出时清掉上一份译文的「已复制」残留
  useEffect(() => {
    if (running) setCopied(false);
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, [running]);

  const provider = providers.find((p) => p.id === aiChoice.providerId);

  // deeplink（#/translate?text=… / podic://translate?text=…）：预填并自动翻译
  useEffect(() => {
    const onExternal = (e: Event) => {
      const { text } = (e as CustomEvent<{ text: string }>).detail;
      if (!text) return;
      setInput(text);
      go(text); // deeplink 明确带 text：预填并直接开翻（不经 state，override 传参）
    };
    window.addEventListener("podic:translate", onExternal);
    return () => window.removeEventListener("podic:translate", onExternal);
  }, []);

  const swapLangs = () => {
    if (from === "auto") return;
    const prevFrom = from;
    setFrom(to);
    setTo(prevFrom);
  };

  const go = (override?: string) => {
    if (running) {
      cancel();
      return;
    }
    const src = (override ?? input).trim();
    if (!src) return;
    const hint =
      from === "auto"
        ? `翻译成${langLabel(to)}（自动识别源语言）：\n\n`
        : `把下面的${langLabel(from)}翻译成${langLabel(to)}：\n\n`;
    run("translate", hint + src, { provider_id: aiChoice.providerId, model: aiChoice.model });
  };

  return (
    <div className="mx-auto flex h-full max-w-4xl flex-col px-4 py-5">
      {/* 统一语言切换胶囊栏 */}
      <div className="flex justify-center">
        <div className="podic-surface inline-flex items-center gap-1 rounded-2xl bg-white/85 p-1.5 backdrop-blur dark:bg-zinc-900/85">
          <select
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            aria-label="源语言"
            className="min-w-28 rounded-xl bg-transparent px-3 py-1.5 text-center text-sm font-medium text-zinc-800 outline-none transition-colors hover:bg-zinc-100/80 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            {langs.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={swapLangs}
            disabled={from === "auto"}
            title={from === "auto" ? "自动识别时不可互换" : "互换源语言与目标语言"}
            aria-label="互换语言"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-zinc-500 transition-all hover:bg-emerald-50 hover:text-emerald-600 disabled:cursor-not-allowed disabled:opacity-35 dark:text-zinc-400 dark:hover:bg-emerald-950/60 dark:hover:text-emerald-400"
          >
            <ArrowLeftRightIcon size={15} />
          </button>
          <select
            value={to}
            onChange={(e) => setTo(e.target.value)}
            aria-label="目标语言"
            className="min-w-28 rounded-xl bg-transparent px-3 py-1.5 text-center text-sm font-medium text-zinc-800 outline-none transition-colors hover:bg-zinc-100/80 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            {langs.filter((l) => l.id !== "auto").map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 输入/译文：手机固定高度让按钮留在首屏，桌面双栏铺满 */}
      <div className="mt-4 grid grid-rows-2 gap-3.5 lg:min-h-0 lg:flex-1 lg:grid-cols-2 lg:grid-rows-1">
        <div className="podic-surface flex h-44 w-full flex-col rounded-2xl bg-white/88 backdrop-blur transition-all duration-200 focus-within:border-emerald-500/70 focus-within:bg-white focus-within:shadow-[0_0_0_4px_rgb(191_58_24/0.1)] lg:h-full dark:bg-zinc-900/80 dark:focus-within:border-emerald-400/70 dark:focus-within:bg-zinc-900 dark:focus-within:shadow-[0_0_0_4px_rgb(221_111_69/0.14)]">
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-zinc-100/90 px-4 dark:border-zinc-800/80">
            <span className="eyebrow text-zinc-400 dark:text-zinc-500">{langLabel(from)}</span>
            <div className="flex items-center gap-2">
              {input.length > 0 && (
                <span className="text-[11px] tabular-nums text-zinc-400">{input.length} 字</span>
              )}
              {input && (
                <button
                  onClick={() => { setInput(""); inputRef.current?.focus(); }}
                  title="清空"
                  aria-label="清空输入"
                  className="rounded-lg p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
                >
                  <XIcon size={14} />
                </button>
              )}
            </div>
          </div>
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // 同 SearchBar：输入法组合中的回车（上屏）不触发翻译
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)
                && !e.nativeEvent.isComposing && e.keyCode !== 229) go();
            }}
            placeholder="输入要翻译的文本…（Ctrl+Enter 翻译）"
            className="min-h-0 w-full flex-1 resize-none bg-transparent p-4 text-[15px] leading-relaxed text-zinc-900 outline-none placeholder:text-zinc-400 dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
        </div>

        <div className="podic-surface flex h-44 w-full flex-col rounded-2xl bg-zinc-50/75 backdrop-blur lg:h-full dark:bg-zinc-900/65">
          {/* 工具行：语言标签 + 复制按钮固定在顶部，不遮正文、不随滚动走 */}
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-zinc-200/60 px-4 dark:border-zinc-800/80">
            <span className="eyebrow text-emerald-700/80 dark:text-emerald-400/80">
              {langLabel(to)} · 译文
            </span>
            {text && !running && (
              <button
                onClick={async () => {
                  if (await copyText(text)) {
                    setCopied(true);
                    if (copyTimer.current) window.clearTimeout(copyTimer.current);
                    copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
                  }
                }}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  copied
                    ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "border-zinc-200/80 bg-white/90 text-zinc-500 hover:border-emerald-300 hover:text-emerald-600 dark:border-zinc-700/70 dark:bg-zinc-900/90 dark:text-zinc-400 dark:hover:border-emerald-700 dark:hover:text-emerald-400"
                }`}
              >
                <CopyIcon size={12} />
                {copied ? "已复制 ✓" : "复制"}
              </button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {error && (
              <p className="rounded-xl border border-red-200 bg-red-50/70 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950/40 dark:text-red-400">
                {error}
              </p>
            )}
            {text ? (
              <Markdown text={text} />
            ) : (
              !running && <p className="text-sm text-zinc-400 dark:text-zinc-500">译文将显示在这里</p>
            )}
          </div>
        </div>
      </div>

      {/* 动作行：输入框下方、贴手性侧 */}
      <div className="action-row mt-4">
        <button
          onClick={() => go()}
          disabled={!provider || (!input.trim() && !running)}
          className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-medium text-white shadow-xs transition-all hover:bg-emerald-700 active:scale-[0.98] disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
        >
          {running ? "停止" : "翻译"}
        </button>
        <ModelPicker
          providerId={aiChoice.providerId}
          model={aiChoice.model}
          onChange={setAiChoice}
        />
        {running && (
          <span className="inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
            <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
            翻译中…
          </span>
        )}
      </div>
    </div>
  );
}
