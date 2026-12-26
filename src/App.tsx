import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { FONT_ZOOM, useSettings } from "./SettingsContext";
import ConfirmDialog from "./components/ConfirmDialog";
import DailySentenceDialog from "./components/DailySentenceDialog";
import LanguageSwitcher from "./components/LanguageSwitcher";
import { BookOpenIcon, ChevronLeftIcon, GearIcon, LanguagesIcon, SearchIcon, StarIcon } from "./components/icons";
import ReadingView from "./views/ReadingView";
import SearchView from "./views/SearchView";
import TranslateView from "./views/TranslateView";
import FavoritesView, { type FavoritesSub } from "./views/FavoritesView";
import SettingsView, { type SettingsSub } from "./views/SettingsView";
import type { Lang, View } from "./types";
import { parseHash } from "./lib/router";
import { useInstall } from "./lib/installStore";
import { useSettingsDirty } from "./lib/dirtyStore";
import { usePracticeActive } from "./lib/practiceStore";
import { saveSettings } from "./api";

/** tab 记忆的本地缓存键；持久化主来源是服务端设置（原生壳冷启动端口随机 →
 * origin 变化后 localStorage 不可靠），这里只做即时恢复与兜底 */
const VIEW_PREF_KEY = "podic.view";

/** URL 驱动的页面定位：每个页面有自己的 hash（#/search、#/settings/packs），
 * 刷新不回首页；App 壳 deeplink（podic://search?q=…）统一转成 hash 跳转 */
// 底部 tab 顺序：查词固定居中（左右利手都在拇指易点区），其余按手性分布，
// 右利手 = 设置-阅读-查词-翻译-生词，左利手镜像（桌面 Sidebar 固定顺序不随 hand 变）
const NAV_ORDER: View[] = ["settings", "reading", "search", "translate", "favorites"];
const SETTINGS_SUBS = ["ai", "about", "updates", "packs", "userdict", "languages", "tts", "prompts"] as const;
const viewOf = (p?: string): View =>
  (VIEWS.some((v) => v.id === p) ? p : "search") as View;
const subOf = (s?: string): SettingsSub =>
  (SETTINGS_SUBS as readonly string[]).includes(s ?? "") ? (s as SettingsSub) : null;
const hashUrl = (v: View, s: SettingsSub | null) => `#/${v}${v === "settings" && s ? `/${s}` : ""}`;

const VIEWS: {
  id: View;
  label: string;
  icon: (p: { size?: number; className?: string }) => ReactElement;
}[] = [
  { id: "search", label: "查词", icon: SearchIcon },
  { id: "translate", label: "翻译", icon: LanguagesIcon },
  { id: "reading", label: "阅读", icon: BookOpenIcon },
  { id: "favorites", label: "生词本", icon: StarIcon },
  { id: "settings", label: "设置", icon: GearIcon },
];

export default function App() {
  // 启动恢复上次停留的 tab（白名单校验，脏值回退查词页）；
  // 无 hash 的冷启动先按缓存值渲染，服务端记忆到达后再校正（见下方 effect）
  const [view, setView] = useState<View>(() => {
    try {
      const v = localStorage.getItem(VIEW_PREF_KEY);
      if (v && VIEWS.some((x) => x.id === v)) return v as View;
    } catch { /* 静默 */ }
    return "search";
  });
  // 视图挂载集合：没访问过的 tab 不渲染，冷启动不必付 5 个页面的渲染代价；
  // 访问过的不再卸载，保留输入、滚动与练习会话等内部状态。
  // 查词页始终挂载：openWord 在同一 tick 里 switchView 后同步派发 podic:search，
  // 懒挂载会让监听器还没注册（该事件不能改成延帧，词条详情依赖它立即生效）。
  const [mountedViews, setMountedViews] = useState<Set<View>>(
    () => new Set<View>(["search", view]),
  );
  useEffect(() => {
    setMountedViews((prev) => (prev.has(view) ? prev : new Set(prev).add(view)));
  }, [view]);

  // 设置页二级页状态提升：返回键/浏览器返回的导航语义需要感知它
  const [settingsSub, setSettingsSub] = useState<SettingsSub>(null);
  // 生词本子页（练习/单词量测试）：同 settingsSub 进返回栈；会话数据由 FavoritesView 持有
  const [favoritesSub, setFavoritesSub] = useState<FavoritesSub>(null);
  // 每日一句弹层：占一个临时 history 条目（携带当前视图状态），返回键只关弹层。
  // ref 镜像供 popstate 用：连续两次返回事件间 state 更新可能还没落，ref 是同步真相
  const [dailyOpen, setDailyOpen] = useState(false);
  const dailyOpenRef = useRef(false);
  // 词条详情：openWord 压入 word 条目（URL 带 ?q= 刷新可恢复），返回键从词条退回上一页。
  // 不占条目时，词条页按返回会直接落到底弹退出确认（验收反馈）
  const [wordOpen, setWordOpen] = useState(false);
  const wordOpenRef = useRef(false);
  // 阅读态：文章 id | "new"(粘贴) | null(列表)；进返回栈与 settingsSub 同路径。
  // 持久化到 localStorage：切 tab / 重启 app 都恢复上次读到的文章
  const [articleId, setArticleId] = useState<number | "new" | null>(() => {
    try {
      const v = localStorage.getItem("podic.reading.article");
      if (!v) return null;
      if (v === "new") return "new";
      const n = Number(v);
      return Number.isInteger(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  });
  // 语言选择持久化；初始值不校验枚举（多语言化后集合动态），注册表加载后统一校验
  const [lang, setLangState] = useState<Lang>(() => {
    try {
      return localStorage.getItem("podic.lang") || "en";
    } catch {
      return "en";
    }
  });

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem("podic.lang", l);
    } catch { /* 静默 */ }
  }, []);
  // 顶栏点语言后跳到查词页并聚焦输入框的次数（SearchBar 监听变化聚焦）
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);
  const { fontScale, hand, languages, loaded: settingsLoaded, lastView } = useSettings();

  // 注册表校验：当前语言被移出列表（多端同步/重置）后回退首项并持久化；每次列表变化重跑
  useEffect(() => {
    if (languages.length > 0 && !languages.some((l) => l.code === lang)) {
      setLang(languages[0].code);
    }
  }, [languages, lang, setLang]);
  // 右手: 高频入口靠右（查词在最右、拇指热区）；左手: 原顺序
  const navViews = (hand === "right" ? NAV_ORDER : [...NAV_ORDER].reverse())
    .map((id) => VIEWS.find((v) => v.id === id)!);
  // 各 tab 常驻（display 切换）保住内部状态；滚动位置按 tab 记忆恢复
  const mainRef = useRef<HTMLElement>(null);
  const scrollPos = useRef<Partial<Record<View, number>>>({});

  const switchView = (v: View) => {
    if (v === view) return;
    markNav(); // 用户主动导航（tab 点击 / hash 跳转 / 原生返回），记忆校正不再介入
    if (mainRef.current) scrollPos.current[view] = mainRef.current.scrollTop;
    setView(v);
    // 设置子页/阅读态/生词本子页都不因切 tab 清掉：回对应 tab 回到最后停留的页面
  };

  // 顶栏点语言 = 「用这个语言查词」：在任何页面都切到查词并聚焦输入框
  const switchLangToSearch = (l: Lang) => {
    setLang(l);
    switchView("search");
    setSearchFocusSeq((n) => n + 1);
  };

  useEffect(() => {
    try {
      if (typeof articleId === "number") localStorage.setItem("podic.reading.article", String(articleId));
      else localStorage.removeItem("podic.reading.article"); // null / "new" 都不跨启动保留
    } catch { /* 静默 */ }
  }, [articleId]);

  // 每日一句开/关：开 = 压入临时条目（复制当前视图状态）；关 = 退栈消费该条目。
  // 「查看单词」不退栈——它压入新的查词条目，返回时自然回到弹层之前的页面
  const openDaily = () => {
    history.pushState(
      { podic: 1, daily: 1, view, sub: settingsSub, article: articleId, favSub: favoritesSub },
      "",
      hashUrl(view, settingsSub),
    );
    dailyOpenRef.current = true;
    setDailyOpen(true);
  };
  const closeDaily = () => {
    dailyOpenRef.current = false;
    setDailyOpen(false);
    history.back(); // popstate 早退分支只关弹层（此时已关，幂等）
  };
  // 关词条详情：清查询（SearchView 监听 close-word）+ 退掉词条条目。
  // ref 先置 false，popstate 早退分支看到"已关"直接走正常恢复
  const closeWord = () => {
    wordOpenRef.current = false;
    setWordOpen(false);
    window.dispatchEvent(new CustomEvent("podic:close-word"));
    history.back();
  };

  // ---- 返回语义（Android 返回键 / 浏览器返回）----
  // 栈结构: [进入前历史, base(查词根), sentinel(查词根哨兵), ...导航条目]
  // - 哨兵保证「查词根再返回」永远落在同文档（跨文档返回无法拦截），此时弹退出确认
  // - App 壳不走 history：PodicAndroid 桥直接问 JS 能否回退
  const restoring = useRef(false);
  const exitAllowed = useRef(false);
  const [exitAsk, setExitAsk] = useState(false);
  // 离开拦截：词典下载进行中 / 设置有未保存修改时，切 tab 前确认
  const installState = useInstall();
  const settingsDirty = useSettingsDirty();
  const practiceActive = usePracticeActive();
  // 练习/自测进行中需要卸载会话时的确认（返回键/浏览器返回共用）：
  // 携带确认后要执行的动作，取消则原地不动
  const [favExitAsk, setFavExitAsk] = useState<null | {
    title: string;
    message: string;
    onConfirm: () => void;
  }>(null);
  const [leaveAsk, setLeaveAsk] = useState<{ view: View; reason: "install" | "dirty" } | null>(null);
  const guardView = (v: View) => {
    if (v === view) return;
    if (settingsDirty) setLeaveAsk({ view: v, reason: "dirty" });
    else if (installState) setLeaveAsk({ view: v, reason: "install" });
    else switchView(v);
  };
  // 初始定位：读 URL hash 恢复页面（刷新/网页直链），返回栈 base/sentinel 也落在该 URL 上。
  // 无路径的冷启动（裸 URL）保持缓存恢复的 tab；带明确路径（含 #/search）则 hash 优先。
  // 幂等保护：StrictMode 双跑时第二次直接返回——否则首次运行生成的 #/search
  // 会被当成「明确 hash」，阻断后面的服务端记忆校正（评审 R05）
  const bootViewRef = useRef<View>("search");
  const hashExplicitRef = useRef(false);
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    const r = parseHash();
    const explicit = r.path.length > 0;
    const v = explicit ? viewOf(r.path[0]) : view;
    const s = v === "settings" ? subOf(r.path[1]) : null;
    bootViewRef.current = v;
    hashExplicitRef.current = explicit;
    setView(v);
    if (s) setSettingsSub(s);
    // 字段必须与历史同步 effect 的标准状态一致（含 article/favSub）：曾经只带
    // {podic,view,sub}，挂载时同步 effect 比较不相等又压了一个普通条目，
    // 位置从此离开哨兵——「查看单词」退栈落在它上面，长得和 base 一样，
    // base-check 误判直接弹退出确认（验收反馈：无返回操作却弹退出）
    history.replaceState({ podic: 1, view: v, sub: s, article: articleId, favSub: favoritesSub, base: 1 }, "", hashUrl(v, s));
    history.pushState({ podic: 1, view: v, sub: s, article: articleId, favSub: favoritesSub, sentinel: true }, "", hashUrl(v, s));
    // deeplink 查询参数：#/search?q=…&lang=… / #/translate?text=…
    // 延到下一帧：switchView 触发的渲染要先 commit，目标视图的事件监听器才注册好，
    // 同 tick dispatch 会丢（deeplink 直达翻译页时 TranslateView 还没挂载）
    const q = r.params.get("q");
    if (v === "search" && q) {
      requestAnimationFrame(() =>
        window.dispatchEvent(
          new CustomEvent("podic:search", { detail: { q, lang: r.params.get("lang") } }),
        ),
      );
    }
    const text = r.params.get("text");
    if (v === "translate" && text) {
      requestAnimationFrame(() =>
        window.dispatchEvent(new CustomEvent("podic:translate", { detail: { text } })),
      );
    }
  }, []);

  // ---- tab 记忆（服务端为准，localStorage 兜底）----
  // 「用户是否已经主动导航」：switchView / popstate / hashchange 都算；
  // 服务端记忆校正不算（它走 setView 直写，绕过标记）。单调置位，
  // 避免「当前值恰好等于启动值」被误判为未导航（评审 R04）。
  // navCount 是同一事件的可观察版本：确认退出等不改变 view 的导航
  // 也要触发保存 effect（评审 T02）
  const userNavRef = useRef(false);
  const [navCount, setNavCount] = useState(0);
  const markNav = () => {
    userNavRef.current = true;
    setNavCount((c) => c + 1);
  };
  // 服务端设置到达后校正启动 tab：仅无明确 hash、且用户尚未导航时应用一次
  const viewCorrectedRef = useRef(false);
  useEffect(() => {
    if (viewCorrectedRef.current || !settingsLoaded) return;
    viewCorrectedRef.current = true;
    if (hashExplicitRef.current) return; // deeplink/刷新带明确路径：hash 优先
    if (userNavRef.current) return; // 用户已导航，不抢当前页
    if (lastView && lastView !== view && VIEWS.some((x) => x.id === lastView)) {
      // 直写不经过 switchView：校正不算用户导航，也不重复记滚动位置
      setView(lastView as View);
    }
  }, [settingsLoaded, lastView, view]);

  // 每次 tab 变化持久化：localStorage 即时 + 服务端设置。串行链防乱序落盘。
  // 服务端写入要同时满足：设置已加载（否则兜底值会抢在 GET 前落盘，评审 R03）
  // 且用户真的导航过（启动恢复/校正/deeplink 指定的初始页不写回，明确指定的
  // 页面不该改写记忆的 tab）。失败静默——只是偏好，不值得打扰
  const viewSaveChain = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    try {
      localStorage.setItem(VIEW_PREF_KEY, view);
    } catch { /* 静默 */ }
    if (!settingsLoaded || !userNavRef.current) return;
    viewSaveChain.current = viewSaveChain.current
      .then(() => saveSettings({ last_view: view }))
      .catch(() => { /* 保存失败不影响使用，下次启动用上次成功值 */ });
  }, [view, settingsLoaded, navCount]);
  useEffect(() => {
    if (restoring.current) {
      restoring.current = false;
      return;
    }
    const state = { podic: 1, view, sub: settingsSub, article: articleId, favSub: favoritesSub };
    const hs = { ...(history.state ?? {}) } as Record<string, unknown>;
    delete hs.sentinel;
    if (JSON.stringify(hs) !== JSON.stringify(state)) {
      // pushState 携带 hash URL：返回栈条目自带页面地址，popstate 恢复时地址栏同步
      history.pushState(state, "", hashUrl(view, settingsSub));
    }
  }, [view, settingsSub, articleId, favoritesSub]);

  // hash 跳转（deeplink / 手动改地址）：派生页面状态并按需触发查询
  useEffect(() => {
    const onHash = () => {
      // 任何 hash 跳转（含同页 deeplink 如 #/search?q=…）都算用户导航：
      // 不设置的话，稍晚到达的服务端记忆会把用户从 deeplink 页面拽走（评审 R04）
      markNav();
      const r = parseHash();
      const v = viewOf(r.path[0]);
      const s = v === "settings" ? subOf(r.path[1]) : null;
      if (v !== view) switchView(v);
      // 子页要跟 hash 同时生效：只在「同 view」时设 sub 的话，从查词页点「下载语音」
      // 跳 #/settings/tts 会只切到设置首页（switchView 不清 sub，但本次会话从没有
      // 过 sub 就一直是 null）
      if (v === "settings" && s !== settingsSub) setSettingsSub(s);
      const q = r.params.get("q");
      if (v === "search" && q) {
        requestAnimationFrame(() =>
          window.dispatchEvent(
            new CustomEvent("podic:search", { detail: { q, lang: r.params.get("lang") } }),
          ),
        );
      }
      const text = r.params.get("text");
      if (v === "translate" && text) {
        requestAnimationFrame(() =>
          window.dispatchEvent(new CustomEvent("podic:translate", { detail: { text } })),
        );
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  });
  // 把「能否应用内返回」与回退动作同步给 App 壳（WebView 的 canGoBack 不认 pushState）
  useEffect(() => {
    const w = window as unknown as {
      PodicAndroid?: { setCanGoBack: (v: boolean) => void };
      PodicHarmony?: { setCanGoBack: (v: boolean) => void };
      __podicGoBack?: () => void;
    };
    // 返回语义与 __podicGoBack 动作从同一套规则推导（评审 R06）：
    // 查词根且无二级页才交给壳退出；生词本列表也能返回查词
    const canGoBack = view !== "search" || settingsSub !== null || favoritesSub !== null || dailyOpen || wordOpen;
    w.PodicAndroid?.setCanGoBack(canGoBack);
    w.PodicHarmony?.setCanGoBack(canGoBack);
    w.__podicGoBack = () => {
      if (dailyOpen) {
        closeDaily();
        return;
      }
      if (wordOpen) {
        closeWord();
        return;
      }
      if (settingsSub) setSettingsSub(null);
      else if (view === "reading" && articleId !== null) setArticleId(null);
      else if (view === "favorites" && favoritesSub !== null) {
        // 会话进行中先确认丢弃（首答等级已在服务端，丢的是剩余题目）
        if (practiceActive) {
          setFavExitAsk(
            favoritesSub === "vocab-test"
              ? {
                  title: "放弃本次自测？",
                  message: "未提交的自测不会生成估计结果。",
                  onConfirm: () => setFavoritesSub(null),
                }
              : {
                  title: "结束本次练习？",
                  message: "已答题目的熟练度变化已保存，剩余题目将丢弃。",
                  onConfirm: () => setFavoritesSub(null),
                },
          );
        } else setFavoritesSub(null);
      } else if (favoritesSub !== null) {
        // 在其他 tab 按返回：回到进行中的练习/自测（切走时会话是保留的）
        switchView("favorites");
      } else if (view !== "search") switchView("search");
    };
  }, [view, settingsSub, articleId, favoritesSub, practiceActive, dailyOpen, wordOpen]);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const s = e.state as {
        podic?: number;
        view?: View;
        sub?: SettingsSub;
        article?: number | "new" | null;
        favSub?: FavoritesSub;
        base?: number;
        sentinel?: boolean;
        daily?: number;
        word?: number;
        q?: string;
        lang?: string;
      } | null;
      // 浏览器返回会切换/卸载进行中的练习/自测时（含回退到另一种子页）：
      // 先取消这次返回（推回当前条目），确认放弃后再应用目标状态——不能不吭
      // 一声就把会话清了（评审 R07）
      // 每日一句的临时条目被返回：只关弹层（底下视图状态与压入时相同）。
      // X/遮罩/查看单词走的 closeDaily 已退栈，这里处理的是返回键场景
      if (dailyOpenRef.current && !s?.daily) {
        dailyOpenRef.current = false;
        setDailyOpen(false);
        return;
      }
      // 词条条目被返回：清查询，不落到底（否则词条页按返回直接弹退出）
      if (wordOpenRef.current && !s?.word) {
        wordOpenRef.current = false;
        setWordOpen(false);
        window.dispatchEvent(new CustomEvent("podic:close-word"));
        // 落点是查词页（含查词发起的词条）就留在查词页；其他 tab 发起的
        // 继续走 restoring 回原 tab
        if (!s || viewOf(s.view) === "search") return;
      }
      const targetSub = s?.favSub ?? null;
      const unloadsSession =
        practiceActive && favoritesSub !== null && targetSub !== favoritesSub;
      const cancelPop = () => {
        // 只推回条目、不动 restoring：这里没有 React 状态变化，history effect
        // 不会跑；误置 restoring 会吃掉下一次合法导航的 history 同步（评审 N02）
        history.pushState(
          { podic: 1, view, sub: settingsSub, article: articleId, favSub: favoritesSub },
          "",
          hashUrl(view, settingsSub),
        );
      };
      if (unloadsSession) {
        cancelPop();
        const target = s;
        const isVocab = favoritesSub === "vocab-test";
        setFavExitAsk({
          title: isVocab ? "放弃本次自测？" : "结束本次练习？",
          message: isVocab
            ? "未提交的自测不会生成估计结果。"
            : "已答题目的熟练度变化已保存，剩余题目将丢弃。",
          onConfirm: () => {
            // 这是用户导航：markNav 让保存 effect 观察到（同 tab 确认退出
            // 也要落盘），迟到的服务端记忆也不会抢页面（评审 N03/T02）。
            // 不置 restoring——让 history effect 自然把目标状态推入栈，
            // 条目与画面保持一致（评审 N02）
            markNav();
            if (!target) {
              // 落到应用外的匿名条目：只关会话，留在当前页
              setFavoritesSub(null);
              return;
            }
            setView(viewOf(target.view)); // viewOf 归一化：空串/未知值回查词（评审 T04）
            setSettingsSub(target.sub ?? null);
            setArticleId(target.article ?? null);
            setFavoritesSub(target.favSub ?? null);
          },
        });
        return;
      }
      if (!s?.podic) {
        if (exitAllowed.current) return; // 确认过退出，放行离开页面
        // state=null：hash 赋值产生的匿名条目（已改 replaceState，此处兜底旧条目）。
        // 按当前 hash 恢复页面状态而不是弹退出——用户只是返回了一步 hash 导航
        const r = parseHash();
        const v0 = viewOf(r.path[0]);
        const s0 = v0 === "settings" ? subOf(r.path[1]) : null;
        if (v0 !== view || s0 !== settingsSub) {
          restoring.current = true;
          markNav();
          setView(v0);
          setSettingsSub(s0);
          setFavoritesSub(null);
        }
        return;
      }
      if (s.base && s.view === "search" && !s.sub) {
        // 到达 base（启动时正向标记的栈底）= 查词根再返回：推回哨兵，弹退出确认。
        // 不能靠「长得像 base」（view=search 且无标记）猜：切 tab 回查词压的普通
        // 条目与它同形，「查看单词」退栈落到上面就会误判弹退出（验收反馈）
        history.pushState({ podic: 1, view: "search", sub: null, article: null, favSub: null, sentinel: true }, "");
        setExitAsk(true);
        return;
      }
      restoring.current = true;
      markNav(); // 浏览器返回也是用户导航，记忆校正不再介入
      setView(viewOf(s.view));
      setSettingsSub(s.sub ?? null);
      setArticleId(s.article ?? null);
      // 旧条目无 favSub：内存里还有会话也不凭 state 复活面板（回到生词本列表）
      setFavoritesSub(s.favSub ?? null);
      // 词条条目恢复（forward / 从上层条目返回）：词条还关着就重新打开；
      // 开着就不动（跨条目返回路过时不打断当前内容）
      if (s.word && !wordOpenRef.current) {
        wordOpenRef.current = true;
        setWordOpen(true);
        const q = s.q ?? "";
        const lang = s.lang ?? "";
        if (q) requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("podic:search", { detail: { q, lang } })));
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // 兜底分支读 view/settingsSub/practiceActive/favoritesSub，需随状态更新监听闭包
  }, [view, settingsSub, articleId, favoritesSub, practiceActive, dailyOpen, wordOpen]);

  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = scrollPos.current[view] ?? 0;
  }, [view]);

  // 进设置二级页/阅读文章时内容区回到顶部（原先 SettingsView 里 querySelector("main") 跨层摸 DOM，收归这里）
  useEffect(() => {
    if (settingsSub || articleId !== null) mainRef.current?.scrollTo(0, 0);
  }, [settingsSub, articleId]);

  // 生词本点词 -> 切到查词并查询（SearchView 监听该事件）
  const openWord = (w: string, l: string) => {
    switchView("search");
    window.dispatchEvent(new CustomEvent("podic:search", { detail: { q: w, lang: l } }));
    // 词条详情占一个返回条目（URL 带 q/lang，刷新也能恢复）。article/favSub
    // 快照当前值：切到查词页后历史同步 effect 的标准状态与它一致，不会再叠条目。
    // 查词页发起时当前条目就是弹层条目（每日一句查看单词）或旧词条条目：原地
    // replace 消费，不叠条目也不触发 popstate（back()+push 的组合会让迟到的
    // popstate 竞态关掉刚开的词条）；其他 tab 发起则压入新条目，返回回原 tab
    const entry = { podic: 1, view: "search" as View, sub: null, article: articleId, favSub: favoritesSub, word: 1, q: w, lang: l };
    const url = `${hashUrl("search", null)}?q=${encodeURIComponent(w)}&lang=${encodeURIComponent(l)}`;
    const hs = history.state as { daily?: number; word?: number } | null;
    if (view === "search" && (hs?.daily || hs?.word)) history.replaceState(entry, "", url);
    else history.pushState(entry, "", url);
    wordOpenRef.current = true;
    setWordOpen(true);
  };

  // App 壳深链接入口：podic://search?q=hi&lang=en -> 壳 evaluateJavaScript 调到这里。
  // 统一转 hash（#/search?q=…），hashchange 监听派生页面状态并触发查询
  useEffect(() => {
    (window as unknown as { __podicSearch?: (q: string, lang?: string) => void }).__podicSearch =
      (q, lang) => {
        const params = new URLSearchParams({ q });
        if (lang) params.set("lang", lang);
        window.location.hash = `#/search?${params.toString()}`;
      };
  });

  return (
    <div className="flex h-dvh flex-col text-zinc-900 dark:text-zinc-100">
      {/* 上部：Sidebar + 内容列（内容列高度 = 视口 - 底部导航，滚动区不含 nav） */}
      <div className="flex min-h-0 flex-1">
      {/* Sidebar（桌面端） */}
      <nav className="hidden w-[76px] flex-col items-center gap-1.5 border-r border-zinc-200/75 bg-white/60 py-4 backdrop-blur-md md:flex dark:border-zinc-800/80 dark:bg-zinc-950/60">
        {VIEWS.map((v) => {
          const active = view === v.id;
          return (
            <button
              key={v.id}
              onClick={() => guardView(v.id)}
              aria-current={active ? "page" : undefined}
              className={`relative flex w-14 flex-col items-center gap-1 rounded-xl px-1 py-2 text-[11px] font-medium transition-all ${
                active
                  ? "bg-emerald-50 text-emerald-700 shadow-xs ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/60"
                  : "text-zinc-500 hover:bg-zinc-100/80 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-200"
              }`}
            >
              {active && (
                <span
                  aria-hidden
                  className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-emerald-600 dark:bg-emerald-400"
                />
              )}
              <v.icon size={20} className="mx-auto" />
              <span>{v.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar: logo + language switcher（右手时选项靠右） */}
        {/* header 整体按手性镜像：右手=装饰在左、控件在右（拇指位）；左手相反 */}
        <header
          className={`sticky top-0 z-10 flex h-14 shrink-0 items-center justify-between border-b border-zinc-200/75 bg-white/65 px-4 backdrop-blur-md dark:border-zinc-800/75 dark:bg-zinc-950/65 ${
            hand === "left" ? "flex-row-reverse" : ""
          }`}
        >
          {/* 印章 / 语言切换 / 返回 是独立子元素，justify-between 才能把控件推到拇指侧 */}
          <div className={`flex items-center gap-2.5 ${hand === "left" ? "flex-row-reverse" : ""}`}>
            <button className="seal" aria-label="每日一句" title="每日一句" onClick={openDaily}>典</button>
            <div className="hidden select-none sm:block">
              <span className="font-dict block text-[15px] font-semibold leading-none tracking-tight text-zinc-900 dark:text-zinc-100">
                Podic
              </span>
              <span className="mt-0.5 block text-[10px] tracking-widest text-zinc-400 dark:text-zinc-500">
                点印见每日一句
              </span>
            </div>
          </div>
          {view !== "reading" && (
            <LanguageSwitcher value={lang} onChange={switchLangToSearch} languages={languages} />
          )}
          {view === "reading" && articleId !== null && (
            <button
              onClick={() => setArticleId(null)}
              className="flex items-center gap-1 rounded-xl border border-zinc-300/90 bg-white/90 px-3 py-1.5 text-sm font-medium text-zinc-700 shadow-xs transition-colors hover:border-emerald-300 hover:bg-emerald-50/60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-emerald-700 dark:hover:bg-emerald-950/40"
            >
              <ChevronLeftIcon size={15} className="text-emerald-600 dark:text-emerald-400" />
              返回列表
            </button>
          )}
        </header>

        {/* 下载进行中的全局指示（词典页自身有卡片内进度，这里覆盖其他页面） */}
        {installState && view !== "settings" && (
          <button
            onClick={() => switchView("settings")}
            className="flex items-center gap-2 border-b border-violet-200 bg-violet-50/70 px-4 py-1.5 text-xs text-violet-600 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-300"
          >
            <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
            {installState.label}下载中
            {installState.p.phase === "download" && installState.p.total > 0
              ? ` ${Math.round((installState.p.downloaded / installState.p.total) * 100)}%`
              : installState.p.phase === "extract"
                ? "（解压中）"
                : ""}
            <span className="ml-auto text-violet-400">查看 ›</span>
          </button>
        )}

        <main
          ref={mainRef}
          className="min-h-0 flex-1 overscroll-contain overflow-y-auto"
          style={{ zoom: FONT_ZOOM[fontScale] }}
        >
          {VIEWS.map((v) =>
            // 当前视图总是同步挂载：deeplink（#/translate?text=…）靠下一帧派发事件，
            // 若等 effect 把 view 写进 mountedViews 再挂载，监听器会晚一拍而丢事件
            !mountedViews.has(v.id) && view !== v.id ? null : (
            <div
              key={v.id}
              className="h-full"
              style={{ display: view === v.id ? "block" : "none" }}
            >
              {v.id === "search" && (
                <SearchView lang={lang} onLangChange={setLang} focusSeq={searchFocusSeq} />
              )}
              {v.id === "translate" && <TranslateView />}
              {v.id === "reading" && (
                <ReadingView lang={lang} articleId={articleId} setArticleId={setArticleId} />
              )}
              {v.id === "favorites" && (
                <FavoritesView
                  active={view === "favorites"}
                  onOpenWord={openWord}
                  sub={favoritesSub}
                  setSub={setFavoritesSub}
                />
              )}
              {v.id === "settings" && <SettingsView sub={settingsSub} setSub={setSettingsSub} curLang={lang} />}
            </div>
            ),
          )}
        </main>
      </div>
      </div>

      {/* Bottom nav（手机端，文档流内：内容区高度天然扣除导航，滚动到头即见底） */}
      <nav className="flex shrink-0 border-t border-zinc-200/75 bg-white/85 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden dark:border-zinc-800/80 dark:bg-zinc-950/85">
        {navViews.map((v) => {
          const active = view === v.id;
          return (
            <button
              key={v.id}
              onClick={() => guardView(v.id)}
              aria-current={active ? "page" : undefined}
              className={`relative flex flex-1 flex-col items-center gap-0.5 py-2 leading-none transition-colors ${
                active
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200"
              }`}
            >
              <span
                className={`flex h-7 w-12 items-center justify-center rounded-full transition-colors ${
                  active ? "bg-emerald-100/90 dark:bg-emerald-950/70" : ""
                }`}
              >
                <v.icon size={20} className="mx-auto" />
              </span>
              <span className="whitespace-nowrap text-[11px] font-medium">{v.label}</span>
            </button>
          );
        })}
      </nav>

      {/* 浏览器场景：查词栈底再按返回的退出确认 */}
      {dailyOpen && (
        <DailySentenceDialog
          lang={lang}
          onClose={closeDaily}
          onOpenWord={(w, l) => {
            // 查看单词先关弹层（复核 R7）。词条条目由 openWord 处理：查词页时
            // 弹层条目被原地 replace 消费（此前是 history.back() 退栈——落到
            // 长得像 base 的普通条目上会误判弹退出确认，验收反馈）
            setDailyOpen(false);
            dailyOpenRef.current = false;
            openWord(w, l);
          }}
        />
      )}
      <ConfirmDialog
        open={exitAsk}
        title="退出 Podic？"
        confirmText="退出"
        onConfirm={() => {
          setExitAsk(false);
          exitAllowed.current = true;
          // App 壳里 go(-2) 无处可去（验收反馈：点了退出没退出）——交给原生 finish；
          // 浏览器场景跨过 base+哨兵离开页面
          if ((window as unknown as { PodicAndroid?: { exitApp?: () => void } }).PodicAndroid?.exitApp) {
            (window as unknown as { PodicAndroid: { exitApp: () => void } }).PodicAndroid.exitApp();
          } else {
            history.go(-2);
          }
        }}
        onCancel={() => setExitAsk(false)}
      />

      {/* 切页拦截：按原因给文案（下载后台继续 / 未保存修改丢弃） */}
      <ConfirmDialog
        open={leaveAsk !== null}
        title={leaveAsk?.reason === "dirty" ? "有未保存的修改" : "词典下载进行中"}
        message={
          leaveAsk?.reason === "dirty"
            ? "设置页的改动尚未保存，离开将丢失。"
            : "下载会在后台继续进行，顶部进度条随时可查看；离开不影响安装。"
        }
        confirmText={leaveAsk?.reason === "dirty" ? "直接离开" : "离开此页"}
        confirmClassName="bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-700"
        onConfirm={() => {
          const v = leaveAsk?.view;
          setLeaveAsk(null);
          if (v) switchView(v);
        }}
        onCancel={() => setLeaveAsk(null)}
      />

      {/* 练习/自测进行中卸载会话前的确认（返回键/浏览器返回共用，文案按子页类型区分） */}
      <ConfirmDialog
        open={favExitAsk !== null}
        title={favExitAsk?.title ?? ""}
        message={favExitAsk?.message ?? ""}
        confirmText="结束练习"
        onConfirm={() => {
          const ask = favExitAsk;
          setFavExitAsk(null);
          ask?.onConfirm();
        }}
        onCancel={() => setFavExitAsk(null)}
      />
    </div>
  );
}
