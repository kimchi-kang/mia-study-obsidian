# 면접 연습 모드 2차 보완 설계안 (v2 Enhancements)

Major Study `1.9.2`에 구현된 면접 연습 모드([INTERVIEW-MODE-DESIGN.md](./INTERVIEW-MODE-DESIGN.md))를 실전 사용성에 맞춰 한 단계 더 고도화하기 위한 설계 문서입니다.
기존 원칙인 **순수 연습 전용(FSRS·`data.json`·동기화 파일·마크다운 형식 불변)**, **메모리 임시 녹음 후 자동 삭제**, **휴대폰 숨김·데스크톱/태블릿 지원**을 그대로 유지합니다.

---

## 1. 추가·보완 범위 요약

| 구분 | 항목 | 핵심 목적 | 우선순위 |
|---|---|---|---|
| **핵심 연습** | ① 리뷰 「다시 연습」 체크 → 2차 턴 바로 시작 | 버벅인 문제만 모아 즉시 재도전 | P1 |
| **핵심 연습** | ② 무음(마이크 입력 0) 조기 경고 | 음소거·잘못된 입력 장치로 인한 무음 녹음 참사 방지 | P1 |
| **핵심 연습** | ③ 목표 답변 시간 (페이스 메이커) | 답변 길이 감각 훈련 및 초과 시각화 | P1 |
| **리뷰 편의** | ④ 리뷰 키워드 칩 클릭 → 인라인 의미 보기 | 리뷰 중 헷갈리는 핵심 개념 즉시 확인 | P2 |
| **리뷰 편의** | ⑤ 리뷰 이동 시 녹음 자동 재생 토글 | 20문제 리뷰 시 반복 조작 최소화 | P2 |
| **진입·통계** | ⑥ 대시보드 과목 선택 + 완료 요약 통계 | 진입 동선 단축 + 평균/최장 답변 시간 파악 | P2 |
| **실전 확장** | ⑦ 면접관 음성 질문 (TTS, 기본 OFF) | 눈으로 읽기 대신 귀로 듣고 답하는 훈련 | P3 |
| **기술 마감** | ⑧ iPad 전체화면 숨김 · WebM 시크바 · 타이머 정리 | 소소한 플랫폼/오디오 엣지케이스 정리 | P1 |

---

## 2. 기능별 상세 설계

### 2.1 리뷰 「다시 연습」 체크 및 2차 턴 재도전 (①)

#### 목적
FSRS 기록을 건드리지 않는 순수 연습 모드의 장점을 살리면서, 리뷰 중 말이 꼬였거나 키워드를 놓친 문제만 골라 **바로 다음 턴으로 재연습**할 수 있게 합니다.

#### 상태 및 데이터 모델
- [interview-overlay.ts](../src/ui/interview-overlay.ts)의 `InterviewSessionItem`에 `retry: boolean` 추가 (기본 `false`).
- [interview-queue.ts](../src/core/interview-queue.ts)의 `InterviewKeyAction`에 `"toggle-retry"` 추가, `reviewing` 단축키 맵에 `["KeyM", "toggle-retry"]` 등록.

#### UI 및 흐름
1. **리뷰 화면**:
   - 질문 카드 상단(또는 리뷰 플레이어 바 우측)에 **「다시 연습 (M)」** 토글 버튼(`data-action="toggle-retry"`, `aria-pressed="true"|"false"`).
   - 체크된 문제는 상단 문제 번호 버튼에 `data-retry="true"`를 붙여 한눈에 구분 (예: 강조 점 또는 작은 표시).
2. **재도전 진입점**:
   - 체크된 문제가 1개 이상일 때:
     - 리뷰 상단 바에 **「체크한 N문제 다시 연습」** 버튼 표시.
     - `requestClose()` 확인창(리뷰 끝내기 / `Esc` / 마지막 문제 `Enter`)에도 **「체크한 N문제 다시 면접 보기」** 선택지 추가.
3. **2차 턴 실행 절차 (`onRetry` 콜백 패턴)**:
   - 기존 `InterviewSession` 내부 상태를 수동 리셋하지 않고, `InterviewSessionOptions.onRetry?: (questionIds: string[]) => void`로 외부(`openInterviewSetup` 측)에 위임합니다.
   - 실행 순서:
     1. `retryIds = completedItems.filter(item => item.retry).map(item => item.questionId)` 추출.
     2. 기존 세션 `close()` 호출 → 1차 턴의 모든 `Blob URL` 해제 및 오디오·타이머 완전 정리.
     3. 이전 세션의 설정(`latest`: `autoRecord`, `targetSeconds`, `speakQuestion`, `playbackRate`, `reviewAutoPlay`)을 유지한 채 `retryIds`로 새 `InterviewRecorder.acquire()` 수행 후 즉시 새 `InterviewSession` 실행.
     4. 마이크 재획득이 실패할 경우 안내 토스트와 함께 녹음 없이 시작할 수 있는 짧은 확인(또는 설정 모달 재오픈)으로 폴백.

```mermaid
flowchart LR
    R["리뷰 모드 (20문제)"] -->|"M 키 / 버튼으로 4문제 체크"| C["체크한 4문제 다시 연습"]
    C -->|"1차 턴 녹음 전부 삭제"| M["마이크 재확보 (기존 설정 유지)"]
    M -->|"새 InterviewSession"| P2["2차 턴 실전 (4문제)"]
```

---

### 2.2 무음(마이크 입력 없음) 조기 경고 (②)

#### 목적
마이크 권한은 허용됐지만 OS 입력 장치가 음소거이거나 빈 가상 마이크가 선택되어 20문제 전체가 무음으로 녹음되는 사고를 초반에 방지합니다.

#### 감지 로직 (순수 상태 헬퍼를 `src/core/interview-queue.ts`에 배치)
```ts
export const SILENCE_LEVEL_THRESHOLD = 0.03; // RMS*4 정규화 레벨 기준
export const SILENCE_WARN_MS = 6000;         // 연속 무음 6초 시 경고

export interface SilenceMonitorState {
  heardVoice: boolean;     // 세션 중 1회라도 정상 음성이 감지되었는지
  silentSinceMs: number | null;
  warningVisible: boolean;
}
```
- **규칙**:
  - `startLevelMeter` (`100ms` 주기)에서 매 틱 `level`을 전달해 상태 갱신.
  - 한 번이라도 `level >= SILENCE_LEVEL_THRESHOLD`가 되면 `heardVoice = true`, `warningVisible = false`로 전환하고, **해당 세션에서는 더 이상 경고하지 않음** (답변을 떠올리느라 잠시 침묵하는 상황의 오탐 방지).
  - `heardVoice === false` 상태에서 누적 녹음 시간이 `SILENCE_WARN_MS`(6초)를 넘으면 `warningVisible = true`.
- **UI**:
  - 실전 화면 하단 푸터 위(또는 내부)에 비침습적 상태 배너 표시 (`role="status"`, `aria-live="polite"`):
    - `"마이크 소리가 들리지 않습니다. 음소거 또는 입력 장치를 확인하세요."`
  - 소리가 들어오는 즉시 배너 자동 숨김.

---

### 2.3 목표 답변 시간 · 페이스 메이커 (③)

#### 설정 저장 (`InterviewPreferences` 확장, 기기 로컬 `studyUi` 전용)
```ts
export type InterviewTargetSeconds = 0 | 30 | 60 | 90;
// InterviewPreferences에 추가:
// targetSeconds: InterviewTargetSeconds (기본 0 = 제한 표시 없음)
```
- `parseInterviewPreferences`에서 허용 값(`0 | 30 | 60 | 90`) 외에는 `0`으로 안전 폴백하므로 기존 1.9.x 로컬 저장값과 100% 하위 호환됩니다.

#### UI 동작
- **시작 설정 모달**: `목표 답변 시간` 드롭다운 (`없음` / `30초` / `1분` / `1분 30초`).
- **실전 화면**:
  - `targetSeconds === 0`: 기존 그대로 `0:24`
  - `targetSeconds > 0`: `0:24 / 1:00` 표시
  - 경과 시간 >= `targetSeconds`가 되면 `.mia-interview-rec`에 `data-overtime="true"` 부여 (강조색·굵기 변화로 시각 신호만 제공, 강제 종료 없음).
- **리뷰 화면**:
  - `targetSeconds > 0`이고 해당 문제 녹음 길이가 `targetSeconds * 1000`을 초과했으면, 상단 번호 버튼과 재생 시간 옆에 `data-overtime="true"` 표시.

---

### 2.4 리뷰 키워드 칩 클릭 → 오버레이 내 인라인 의미 보기 (④)

#### 설계상 중요 제약 (Obsidian `Modal` 충돌 회피)
현재 `.mia-interview-overlay`는 다음 특성을 가집니다:
1. `z-index: calc(var(--layer-modal, 1000) + 10)` (Obsidian 기본 `Modal`보다 위)
2. `document` 캡처 리스너(`keydown`, `focusin`)로 포커스를 오버레이 내부에 가둠
3. OS 전체화면(`requestFullscreen`) 시 브라우저 top-layer 특성상 `this.root` 바깥 DOM(`.modal-container`)은 화면에 아예 보이지 않음

따라서 기존 `KeywordMeaningModal`을 그대로 열면 오버레이 뒤에 가려지거나 포커스·`Esc`가 충돌합니다.

#### 해결 방식: 오버레이 내부 인라인 시트 (`this.keywordSheet`)
- `InterviewSessionOptions`에 순수 읽기 콜백 추가:
  ```ts
  export interface InterviewKeywordContent {
    title: string;
    filePath: string;
    markdown: string | null;
    warning?: string;
  }
  loadKeywordMeaning?: (
    target: string,
    label: string,
    sourcePath: string,
  ) => Promise<InterviewKeywordContent>;
  ```
- 연결부(`openSession` 내부)에서는 기존 [keyword-path.ts](../src/core/keyword-path.ts)의 `keywordLinkPath`와 [keyword-note.ts](../src/core/keyword-note.ts)의 `readKeywordMeaning`, `app.vault.cachedRead`만 사용해 읽기 전용으로 의미를 조회합니다. (보관함 쓰기·노트 생성 없음 → 순수 연습 원칙 유지)
- **UI 동작**:
  - 리뷰 화면의 핵심/보조 키워드 칩을 `<span class="mia-interview-chip">` → `<button type="button" class="mia-interview-chip" data-action="keyword">`로 변경 (`aria-label="${label} 의미 보기"`).
  - 클릭 시 `this.root` 안에 `mia-interview-confirm`과 같은 계층의 인라인 시트(`role="dialog"`, `aria-modal="true"`)를 띄우고 `this.screen.inert = true` 설정.
  - 비동기 조회 중 시트가 닫히거나 다른 키워드를 열면 revision 번호로 오래된 응답을 무시.
  - `Esc` 또는 닫기 버튼(또는 배경 클릭)으로 시트만 닫고 원래 눌렀던 키워드 칩으로 포커스 복원.

---

### 2.5 리뷰 문제 이동 시 녹음 자동 재생 토글 (⑤)

#### 설정 저장 (`InterviewPreferences` 확장)
- `reviewAutoPlay: boolean` (기본 `false`, 기기 로컬 `studyUi`에 기억).
- 리뷰 단축키에 `["KeyA", "toggle-autoplay"]` 추가.

#### UI 및 동작
- 리뷰 플레이어 바에 **「자동 재생」** 토글 버튼(`data-action="toggle-autoplay"`, `aria-pressed="true"|"false"`, 툴팁 `문제 넘길 때 자동 재생 (A)`).
- `reviewAutoPlay === true`인 상태에서 `goToReview(index)`로 이동하면 해당 항목에 녹음이 있을 때 자동으로 재생 시작.
- **WebM 길이 보정(`prepareWebmDuration`)과의 충돌 방지**:
  - `audio.duration`이 `Infinity`라서 `1e9` 탐색 보정이 필요한 경우, 보정이 끝나 `currentTime = 0`으로 돌아온 직후(`reset` 완료 시점)에 `play()`를 실행합니다.
  - 보정 중 사용자가 다른 문제로 이동하거나 일시정지를 요청하면 대기 중이던 자동 재생 예약을 취소합니다.
  - 브라우저 정책으로 `play()`가 거절되더라도 기존처럼 조용히 무시하고 수동 재생 버튼을 유지합니다.

---

### 2.6 대시보드 시작 모달 과목 선택 + 완료 요약 통계 (⑥)

#### 대시보드 시작 모달 과목 선택
- 현재 [openInterviewSetup](../src/ui/interview-overlay.ts#L771)은 `entry.subject`가 넘어온 경우(과목 카드 클릭)에만 해당 과목 1개를 출제 범위에 추가합니다.
- 개선:
  - 등록된 과목 목록(`ctx.plugin.listSubjects()` ∪ `index.registered`의 고유 과목명, 한국어 정렬)이 1개 이상이면 출제 범위에 **`특정 과목`** 옵션을 항상 포함.
  - `scope === "subject"`가 선택되면 바로 아래에 **「과목」** 드롭다운을 표시(과목 카드에서 진입한 경우 해당 과목이 기본 선택, 대시보드 상단에서 진입한 경우 첫 과목이 기본 선택).
  - `updatePreview()`의 문제 부족 안내(`대상 문제가 N개뿐이라 N문제만 출제합니다.`)를 `weak`/`leech`뿐 아니라 `subject`·`filtered`·`all` 모든 범위에서 목표 수보다 대상이 적을 때 일관되게 표시.

#### 완료 화면 답변 시간 통계 (`summarizeInterviewSession` in `src/core/interview-queue.ts`)
```ts
export interface InterviewSessionStats {
  totalQuestions: number;
  recordedCount: number;
  totalDurationMs: number;
  averageDurationMs: number | null;
  longest: { order: number; durationMs: number } | null;
  overtimeCount: number;
}
```
- 완료 화면(`renderCompleted`) 표시 예시:
  - 기본: `20문제 완료 · 녹음 20개 · 총 14분 32초`
  - 보조 줄: `평균 43초 · 최장 7번 (1:52)` (+ 목표 시간 설정 시 `· 목표 초과 3문제`)

---

### 2.7 면접관 음성 질문 — TTS 모드 (⑦, 선택 옵션 · 기본 OFF)

#### 목적
실제 구술 면접처럼 질문을 눈으로 읽지 않고 **귀로 듣고 즉시 답변**하는 연습을 지원합니다. (외부 API 없이 브라우저 내장 `window.speechSynthesis` 사용)

#### 설정 저장 (`InterviewPreferences` 확장)
- `speakQuestion: boolean` (기본 `false`)
- `hidePromptWhileSpeaking: boolean` (기본 `false`, `speakQuestion === true`일 때만 선택 가능 — 질문이 읽히는 동안 본문을 숨기고 「질문 보기」 버튼으로 필요 시 확인)

#### 텍스트 정제 (`extractSpeakableText` in `src/core/interview-queue.ts`)
- `withoutSourceAttribution` 적용 후, 음성 합성에 부적합한 마크다운 기호를 순수 함수로 정제:
  - 위키링크 `[[경로|표시]]` → `표시`, `[[키워드]]` → `키워드`
  - 마크다운 링크 `[텍스트](url)` → `텍스트`
  - 강조/인라인 코드 `**`, `*`, `` ` `` 제거
  - 블록 수식 `$$...$$`·코드 블록 ```` ```...``` ```` → `"수식"`, `"코드"`로 축약 (또는 생략)
  - 제목과 본문이 같으면 중복 낭독 방지 (제목 1회만 낭독)

#### TTS 래퍼 (`src/ui/interview-speaker.ts`, 신규)
- `InterviewRecorder`와 동일하게 `InterviewSpeakerEnv`로 DI 설계해 jsdom에서 단위 테스트 가능.
- `isInterviewSpeechSupported(env?)`: `typeof speechSynthesis?.speak === "function" && typeof SpeechSynthesisUtterance === "function"`.
- 한국어 음성(`lang.toLowerCase().startsWith("ko")`) 우선 선택, 없으면 시스템 기본 음성 사용.
- **안전 타임아웃**: 일부 WebKit 환경에서 `onend`가 누락되는 버그를 방어하기 위해 `Math.max(4000, text.length * 260)`ms 뒤 강제 완료 처리.
- `cancel()` 호출 시 진행 중 발화 즉시 중단 및 대기 Promise 해제.

#### 녹음과의 타이밍 규칙 (스피커 목소리 혼입 방지)
1. `speakQuestion === true`로 질문이 표시되면:
   - **먼저 TTS로 질문 낭독** (상태 표시: `질문 읽는 중…`, `Space` 또는 버튼으로 낭독 건너뛰고 바로 녹음 시작 가능).
   - 낭독이 끝나면(`onend`) 짧은 간격(200ms) 후 **자동 녹음 시작**.
2. 낭독 중 단축키:
   - `Space` / 「바로 답하기」: 낭독 즉시 취소 → 바로 녹음 시작.
   - `Enter`: 낭독 취소 후 다음 질문으로 이동.
   - `R` (재녹음): 질문을 다시 읽지 않고 바로 재녹음.
   - `L` (질문 다시 듣기, 선택): 현재 녹음을 일시 폐기하고 질문 재낭독 후 녹음 재시작.
3. 세션 종료 / 화면 전환 / `pagehide` 시 반드시 `speaker.cancel()` 호출.

---

### 2.8 소소한 기술 마감 (⑧)

1. **iPadOS 등 미지원 환경에서 전체화면 버튼 숨김**
   - `isFullscreenSupported(root, doc)`: `doc.fullscreenEnabled !== false && typeof root.requestFullscreen === "function"`.
   - 미지원 환경에서는 `fullscreenButton()`을 렌더링하지 않고, 하단 힌트에서도 `F 전체화면` 문구를 제외하며 `KeyF` 입력을 무시.
2. **WebM 길이 보정 시 시크바 동기화 및 깜빡임 제거**
   - [interview-overlay.ts](../src/ui/interview-overlay.ts) `player()` / `prepareWebmDuration()` 보강:
     - `probingDuration` 플래그가 `true`인 동안 `timeupdate` 핸들러가 시크바와 시간 텍스트를 갱신하지 않도록 가드 (`1e9` 점프 순간 시크바가 끝으로 튀는 깜빡임 제거).
     - `durationchange`로 실제 유한 `audio.duration` (`> 0`)을 얻으면 `effectiveDurationSec`을 갱신하고 `seek.max`와 전체 시간 표시를 실제 길이에 맞춤 (기존 `recording.durationMs`는 폴백으로 유지).
3. **`STOP_TIMEOUT_MS` 타이머 정리**
   - [interview-recorder.ts](../src/ui/interview-recorder.ts) `createTake()` 내부에 `let stopTimer: ReturnType<typeof setTimeout> | null = null;` 추가.
   - `finish()` 진입 시 `if (stopTimer !== null) { clearTimeout(stopTimer); stopTimer = null; }` 호출해 정상 종료 시 불필요한 3초 잔여 타이머가 남지 않게 정리.

---

## 3. 변경 파일 및 계층 계획

기존 `src/core/` · `src/services/` · `src/ui/` 3계층 구조(하위 폴더 미생성)를 그대로 유지합니다.

| 파일 | 계층 | 주요 변경 내용 |
|---|---|---|
| `src/core/interview-queue.ts` | Core (수정) | `InterviewPreferences` 확장(`targetSeconds`, `reviewAutoPlay`, `speakQuestion`, `hidePromptWhileSpeaking`), `SilenceMonitorState` 헬퍼, `summarizeInterviewSession`, `extractSpeakableText`, 신규 단축키(`KeyM`, `KeyA`, `KeyL`) |
| `src/ui/interview-recorder.ts` | UI (수정) | `stopTimer` 정리 (`clearTimeout`) |
| `src/ui/interview-speaker.ts` | UI (신규) | `window.speechSynthesis` DI 래퍼 (`speak`, `cancel`, 한국어 음성 선택, 타임아웃 방어) |
| `src/ui/interview-overlay.ts` | UI (수정) | 다시 연습 체크 & `onRetry` 2차 턴, 무음 경고 배너, 목표 시간 표시/초과 강조, 인라인 키워드 의미 시트, 자동 재생 토글, 대시보드 과목 선택, 완료 통계, TTS 연동, 전체화면 미지원 숨김, WebM 시크바 보정 |
| `styles.css` | Styles (수정) | 면접 섹션 안에 초과 강조(`data-overtime`), 다시 연습 체크(`data-retry`), 무음 경고, 인라인 키워드 시트, 키워드 버튼 스타일 추가 (기존 토큰만 사용, `!important` 미사용) |

---

## 4. 단축키 정리 (v2 기준)

| 단계 | 키 (`event.code`) | 동작 | 비고 |
|---|---|---|---|
| **실전** | `Enter` | 녹음 종료 → 다음 질문 (마지막은 완료 화면) | 기존 유지 |
| **실전** | `KeyR` | 현재 질문 다시 녹음 | 기존 유지 |
| **실전** | `Tab` | 키워드 연계 질문 이어받기 | 기존 유지 |
| **실전** | `Space` | (TTS 낭독 중) 낭독 건너뛰고 바로 녹음 | TTS 활성 시에만 |
| **실전** | `KeyL` | (TTS 활성 시) 질문 다시 듣기 | TTS 활성 시에만 |
| **실전·리뷰** | `KeyF` | OS 전체화면 토글 | 전체화면 지원 환경만 |
| **리뷰** | `Space` / `KeyP` | 내 녹음 재생 / 일시정지 | 기존 유지 |
| **리뷰** | `ArrowLeft` / `ArrowRight` / `Enter` | 이전 / 다음 문제 (마지막은 끝내기 확인) | 기존 유지 |
| **리뷰** | `BracketLeft` / `BracketRight` | −5초 / +5초 이동 | 기존 유지 |
| **리뷰** | `KeyS` | 재생 배속 순환 (`1.0x` / `1.25x` / `1.5x`) | 기존 유지 |
| **리뷰** | `KeyM` | **다시 연습 체크 토글** | **신규** |
| **리뷰** | `KeyA` | **문제 이동 시 자동 재생 토글** | **신규** |
| **전체** | `Escape` | 시트/확인창 닫기 → 전체화면 해제 → 종료 확인 | 2단계 Esc 유지 |

---

## 5. 단계별 구현 순서 제안 (작은 단위로 나누어 검증)

1. **1차 배치 (핵심 연습 + 마감)**: `② 무음 경고` + `③ 목표 시간 & 완료 통계` + `⑧ 기술 마감 3건` + `⑥ 대시보드 과목 선택`
2. **2차 배치 (리뷰 강화)**: `① 다시 연습 체크 & 2차 턴` + `④ 인라인 키워드 의미 시트` + `⑤ 리뷰 자동 재생 토글`
3. **3차 배치 (확장)**: `⑦ 면접관 음성 질문(TTS)` (`interview-speaker.ts` 신설)

---

## 6. 검증 계획

### 자동화 테스트 (Vitest)
- `tests/interview-queue.test.ts` 보강:
  - `parseInterviewPreferences` 신규 필드 기본값·하위 호환·잘못된 값 폴백 검증
  - `SilenceMonitorState` 6초 경과 경고, 1회 음성 감지 후 무경고, 경고 중 음성 감지 시 해제 검증
  - `summarizeInterviewSession` 평균·최장·목표 초과 계산 검증
  - `extractSpeakableText` 위키링크·마크다운·수식 정제 및 중복 제거 검증
- `tests/interview-recorder.test.js` 보강:
  - 정상 `stop` 시 `STOP_TIMEOUT_MS` 타이머가 `clearTimeout`으로 정리되는지 검증
- `tests/interview-speaker.test.js` (신규):
  - `speechSynthesis` 미지원 폴백, 한국어 음성 우선 선택, `cancel()` 시 Promise 즉시 해제, `onend` 누락 타임아웃 검증
- `tests/interview-session-v2.test.js` (신규):
  - 리뷰 `KeyM` 체크 → `onRetry` 호출 시 기존 녹음 `revokeObjectURL` 정리 후 체크된 ID만 전달 확인
  - 인라인 키워드 시트 열기 → `Esc`로 시트만 닫히고 리뷰 유지 + 포커스 복원 확인
  - 리뷰 자동 재생 토글(`KeyA`) + WebM `Infinity` 보정 중 시크바 깜빡임 방지 및 보정 후 재생 확인
  - 무음 경고 배너 표시 및 음성 감지 시 자동 해제 확인
  - TTS 활성 시 낭독 완료 후 녹음 시작, `Space`로 건너뛰기, 종료 시 `cancel()` 호출 확인
  - `fullscreenEnabled === false` 환경에서 전체화면 버튼 숨김 확인
- 전체 회귀: `npm run verify:full` (타입 체크, `tests/architecture.test.ts` 포함) 통과 확인

### 수동 QA 체크리스트 (macOS + iPad)
1. **다시 연습 2차 턴**: 20문제 중 3문제 체크 → 재도전 진입 시 1차 녹음이 정리되고 3문제만 새로 녹음·리뷰되는지
2. **무음 경고**: 마이크 음소거 상태로 시작 → 6초 뒤 경고 표시 → 음소거 해제 후 말하면 즉시 사라지는지
3. **목표 시간**: `30초` 설정 → `0:30 / 0:30` 초과 시 강조 표시 + 완료 화면에 초과 수/평균/최장 표시되는지
4. **키워드 의미 시트**: OS 전체화면 상태에서 리뷰 키워드 클릭 → 시트가 가려지지 않고 정상 표시 + `Esc`로 시트만 닫히는지
5. **자동 재생 + WebM 시크바**: 자동 재생 ON으로 문제 넘길 때 시크바 깜빡임 없이 바로 재생되는지
6. **TTS (macOS / iPad)**: 질문 낭독 중 마이크에 스피커 소리가 섞이지 않는지, `Space` 건너뛰기와 종료 시 발화가 즉시 끊기는지
7. **iPadOS**: `전체화면 (F)` 버튼이 미지원 환경에서 깔끔하게 숨겨지는지
