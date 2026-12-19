import { ladderOrder, ladderStageCount } from "../core/question-ladder";
import { reportUiFailure } from "./error-message";
import { groupKeywordQuestions, keywordKey, rankKeywordWeakness } from "../core/keyword-radar";
import type { KeywordReference } from "../core/models";
import type { KeywordNoteEntry } from "../services/keyword-operations";
import { renderQuestionHeading } from "./question-row";
import type { StudyPageContext } from "./study-page-context";
import { renderCardManagementMenu } from "./card-management-menu";
import { bindSearchInput } from "./search-input";
import { bindDetailsReveal } from "./nav-glide";

/** 키워드 이름의 숫자는 크기대로 비교한다(2진 < 10진). */
const numericLabels = new Intl.Collator("ko", { numeric: true });
/** 노트 변경·동기화로 화면을 다시 그려도 검색어와 정렬을 지키도록 화면(뷰)마다 기억한다. */
const keywordViewState = new WeakMap<StudyPageContext, { query: string; sort: string }>();
/** 나눠 그릴 때 바로 그리는 카드 수. 큰 화면의 첫 화면을 채우고도 남는다. 나머지는 첫 화면이 뜬 뒤 이어서 그린다. */
export const FIRST_KEYWORD_CARDS = 60;
const KEYWORD_CARD_CHUNK = 120;

/**
 * progressive: 화면이 맨 위에서 시작할 때(다른 탭에서 들어올 때) true. 키워드가 많으면 처음 카드만 바로 그려
 * 탭이 빨리 뜨게 한다. 아래로 내려 본 채로 다시 그릴 때 나눠 그리면 내용이 잠깐 짧아져 스크롤 위치가 튀므로 그때는 한 번에 그린다.
 */
export function renderKeywords(ctx: StudyPageContext, root: HTMLElement, options: { progressive?: boolean } = {}): void {
  const { index, store, fsrs } = ctx.plugin;
  const groups = groupKeywordQuestions(index.registered);
  type Links = NonNullable<ReturnType<typeof groups.get>>["questions"];
  type KeywordItem = { keyword: KeywordReference; questions: Links; entry?: KeywordNoteEntry };
  const keywords = new Map<string, KeywordItem>();
  for (const entry of ctx.plugin.listKeywordNotes()) {
    const keyword = { target: entry.target, label: entry.name, raw: `[[${entry.target}|${entry.name}]]` };
    const key = keywordKey(keyword);
    keywords.set(key, { keyword, questions: groups.get(key)?.questions ?? new Map(), entry });
  }
  for (const [key, group] of groups) if (!keywords.has(key)) keywords.set(key, group);
  const noteNames = new Map([...keywords].map(([key, item]) => [key, item.keyword.label]));
  const ranked = rankKeywordWeakness(groups, store.reviews, fsrs, noteNames);
  const scores = new Map(ranked.map((item, i) => [item.key, i]));
  const showMeaning = (item: KeywordItem) => {
    const first = item.questions.values().next().value;
    const path = first?.question.filePath ?? item.entry?.filePath;
    if (path) ctx.plugin.showKeywordMeaning(item.keyword.target, item.keyword.label, path);
  };
  if (ranked.length) {
    const radar = root.createEl("section", { cls: "mia-keyword-radar" });
    radar.createEl("h3", { text: "흔들리는 개념 Top 5" });
    const rows = radar.createEl("ol");
    for (const item of ranked.slice(0, 5)) {
      const row = rows.createEl("li");
      const keyword = keywords.get(item.key)!;
      row.createEl("button", { text: item.label, cls: "mia-radar-name", attr: { "aria-label": `${item.label} 의미 보기` } })
        .addEventListener("click", () => showMeaning(keyword));
      row.createEl("span", { cls: "mia-muted", text: `기억률\u00a0${Math.round(item.averageRecall * 100)}% · 문제\u00a0${item.studied}/${item.total} 학습 · 잊음\u00a0${item.lapses}회 · 최근 못\u00a0암기\u00a0${item.again} · 애매\u00a0${item.hard}` });
      row.createEl("button", { text: "이 개념 학습", cls: "mia-radar-start" })
        .addEventListener("click", () => ctx.startFocusedReview(item.questionIds));
    }
  }
  const toolbar = root.createDiv({ cls: "mia-toolbar mia-keyword-toolbar" });
  const search = toolbar.createEl("input", { type: "search", placeholder: "키워드 검색", attr: { "aria-label": "키워드 검색" } });
  const sort = toolbar.createEl("select", { attr: { "aria-label": "키워드 정렬" } });
  sort.createEl("option", { text: "연결 문제 많은 순", attr: { value: "linked" } });
  sort.createEl("option", { text: "취약 순", attr: { value: "weak" } });
  toolbar.createEl("button", { text: "키워드 추가", cls: "mod-cta" }).addEventListener("click", () => {
    ctx.plugin.openKeywordEditor();
  });
  const remembered = keywordViewState.get(ctx) ?? { query: "", sort: "linked" };
  keywordViewState.set(ctx, remembered);
  search.value = remembered.query;
  sort.value = remembered.sort === "weak" ? "weak" : "linked";
  const grid = root.createDiv({ cls: "mia-keyword-grid" });
  // 다시 그릴 때마다 올린다. 이어 그리던 카드는 자기 차례가 지났으면 멈춘다.
  let generation = 0;
  const renderCard = (key: string, item: KeywordItem, keywordBuildUp: boolean) => {
    const links = [...item.questions.values()];
    const questions = links.map(link => link.question);
    const coreCount = links.filter(link => link.core).length;
    const subCount = links.filter(link => link.sub).length;
    const card = grid.createDiv({ cls: "mia-keyword" });
    const titleRow = card.createDiv({ cls: "mia-card-title-row" });
    const title = titleRow.createEl("strong", {
      text: item.keyword.label,
      attr: { tabindex: "0", role: "button", "aria-label": `키워드 ${item.keyword.label} 의미 보기` },
    });
    title.addEventListener("click", () => showMeaning(item));
    // 일반 버튼처럼 Enter는 누를 때, Space는 손을 뗄 때 연다(Space 누름은 화면 스크롤만 막는다).
    title.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (event.key === "Enter") showMeaning(item);
    });
    title.addEventListener("keyup", (event) => {
      if (event.key !== " ") return;
      event.preventDefault();
      showMeaning(item);
    });
    const editEntry = item.entry ?? {
      name: item.keyword.label === item.keyword.target
        ? (item.keyword.target.replaceAll("\\", "/").split("/").at(-1) ?? item.keyword.label).replace(/\.md$/i, "")
        : item.keyword.label,
      target: item.keyword.target,
    };
    renderCardManagementMenu(titleRow, item.keyword.label, "편집",
      () => ctx.plugin.openKeywordEditor(editEntry),
      () => ctx.plugin.confirmDeleteKeyword(editEntry));
    card.createEl("span", { text: `${questions.length}문제 · 핵심 ${coreCount} · 보조 ${subCount}` });
    const review = card.createEl("button", { text: "연결 문제 시험" });
    review.disabled = questions.length === 0;
    review.addEventListener("click", () => {
      ctx.startReview(questions.map((question) => question.id));
    });
    const browse = card.createEl("button", { text: "연결 문제 암기" });
    browse.disabled = questions.length === 0;
    browse.addEventListener("click", () => {
      ctx.startReview(questions.map((question) => question.id), "browse");
    });
    if (keywordBuildUp && ladderStageCount(questions) >= 2) {
      const buildUp = card.createEl("button", { text: "정의→응용 빌드업", cls: "mia-keyword-buildup" });
      buildUp.setAttr("aria-label", `${item.keyword.label} 연결 문제를 정의형부터 응용형까지 단계순으로 시험`);
      buildUp.title = "정의 → 원리 → 비교·예외 → 계산·응용 순서로, 기한과 상관없이 모두 봅니다.";
      buildUp.addEventListener("click", () => ctx.startFocusedReview(ladderOrder(questions).map((question) => question.id)));
    }
    if (questions.length) {
      const details = card.createEl("details", { cls: "mia-keyword-questions" });
      details.createEl("summary", { text: "연결 문제 보기" });
      const browseList = details.createEl("button", {
        cls: "mia-keyword-browse-list",
        text: "문제 탭에서 모아보기",
        attr: { type: "button", "aria-label": `${item.keyword.label} 연결 문제를 문제 탭에서 모아보기` },
      });
      browseList.addEventListener("click", () => ctx.showKeywordQuestions(item.keyword.label, key));
      let rendered = false;
      details.addEventListener("toggle", () => {
        if (!details.open || rendered) return;
        rendered = true;
        for (const question of questions.slice(0, 300)) {
          const questionButton = details.createEl("button", { cls: "mia-keyword-question-link" });
          renderQuestionHeading(ctx, questionButton, question);
          questionButton.addEventListener("click", () => reportUiFailure(ctx.plugin.openQuestionDetail(question)));
        }
      });
    }
  };
  /** 첫 화면이 그려진 뒤 남은 카드를 조금씩 이어 그린다. 다시 그리거나 화면을 떠나면 멈춘다. */
  const renderRemainingCards = (current: number, items: Array<[string, KeywordItem]>, start: number, keywordBuildUp: boolean) => {
    const win = grid.ownerDocument.defaultView;
    let next = start;
    const step = () => {
      if (current !== generation || !grid.isConnected) return;
      for (const [key, item] of items.slice(next, next + KEYWORD_CARD_CHUNK)) renderCard(key, item, keywordBuildUp);
      next += KEYWORD_CARD_CHUNK;
      // 나중에 그린 카드의 「연결 문제 보기」도 처음 그린 카드처럼 열 때 내용이 떠오르게 한다.
      bindDetailsReveal(grid);
      if (next < items.length) (win ?? globalThis).setTimeout(step, 0);
    };
    // 첫 화면을 먼저 그리게 한 프레임 쉰 뒤 시작한다.
    if (typeof win?.requestAnimationFrame === "function") win.requestAnimationFrame(() => win.setTimeout(step, 0));
    else (win ?? globalThis).setTimeout(step, 0);
  };
  const renderGrid = (progressive = false) => {
    const { keywordBuildUp } = ctx.plugin.studyUi.features;
    const current = ++generation;
    remembered.query = search.value;
    remembered.sort = sort.value;
    grid.empty();
    const query = search.value.trim().toLocaleLowerCase("ko");
    const items = [...keywords]
      .filter(([, item]) => !query || `${item.keyword.label}\n${item.keyword.target}`.toLocaleLowerCase("ko").includes(query))
      .sort(([left, a], [right, b]) =>
        (sort.value === "weak" ? (scores.get(left) ?? ranked.length) - (scores.get(right) ?? ranked.length) : 0)
        || b.questions.size - a.questions.size || numericLabels.compare(a.keyword.label, b.keyword.label));
    const first = progressive ? Math.min(FIRST_KEYWORD_CARDS, items.length) : items.length;
    for (const [key, item] of items.slice(0, first)) renderCard(key, item, keywordBuildUp);
    if (first < items.length) renderRemainingCards(current, items, first, keywordBuildUp);
    if (!items.length) grid.createEl("p", {
      text: keywords.size ? "검색 조건에 맞는 키워드가 없습니다." : "키워드를 추가하거나 질문에 핵심/보조 키워드를 연결하면 여기에 나타납니다.",
      cls: "mia-empty",
    });
  };
  // 검색·정렬로 다시 그릴 때는 지우기 전에 스크롤 위치를 본다(지운 뒤에 읽으면 짧아진 내용에 맞춰 위치가 잘린다).
  const renderFromControls = () => renderGrid(root.scrollTop === 0);
  bindSearchInput(search, value => { remembered.query = value; }, renderFromControls);
  sort.addEventListener("change", renderFromControls);
  renderGrid(options.progressive === true);
}
