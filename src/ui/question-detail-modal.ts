import { App, Component, Modal } from "obsidian";
import { QuestionReviewState } from "../core/models";
import { QuestionRecommendation } from "../core/recommendation-engine";
import { ModalOpenGuard } from "./modal-open-guard";
import { QuestionDetailActions, QuestionDetailView, RegisteredQuestion } from "./question-detail-view";
import { bindRatingTapGuard } from "./rating-tap-guard";

export type { QuestionDetailActions } from "./question-detail-view";

/** The question detail as a dialog; the body is shared with the question-list side panel. */
export class QuestionDetailModal extends Modal {
  private renderer: Component | null = null;
  private readonly ratingTapGuard: ReturnType<typeof bindRatingTapGuard>;
  private renderRevision = 0;
  private readonly detail: QuestionDetailView;

  constructor(
    app: App,
    question: RegisteredQuestion,
    review: QuestionReviewState | undefined,
    recommendations: readonly QuestionRecommendation[],
    meanings: ReadonlyMap<string, string>,
    actions: QuestionDetailActions,
    modalOpenGuard = new ModalOpenGuard(),
    openRelated?: (question: RegisteredQuestion) => void,
  ) {
    super(app);
    this.detail = new QuestionDetailView(app, { question, review, recommendations, meanings, actions }, {
      afterAction: () => this.close(),
      afterMutation: () => this.close(),
      ...(openRelated && { openRelated: (target) => {
        this.close();
        openRelated(target);
      } }),
    }, modalOpenGuard);
    this.setTitle(question.heading);
    // 휴대폰 전체 화면 상세에서도 평가 버튼 위를 끌고 지나간 터치가 평가로 들어가지 않게 한다. 모달마다 한 번만 연결한다.
    this.ratingTapGuard = bindRatingTapGuard(this.contentEl);
  }

  async onOpen(): Promise<void> {
    const revision = ++this.renderRevision;
    this.contentEl.empty();
    this.modalEl.addClass("mia-detail-modal");
    this.renderer = new Component();
    this.renderer.load();
    // Modal.open is synchronous: observe renderer failures at this host boundary.
    await this.detail.render(this.contentEl, this.titleEl, this.renderer, () => revision === this.renderRevision)
      .catch((error: unknown) => console.error(error));
  }

  onClose(): void {
    this.renderRevision += 1;
    this.ratingTapGuard.reset();
    this.renderer?.unload();
    this.renderer = null;
    this.modalEl.removeClass("mia-detail-modal");
    this.contentEl.empty();
  }
}
