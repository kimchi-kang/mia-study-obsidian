# 면접 대비 모드 설계안 (Interview Practice Mode)

Major Study(Obsidian 플러그인)에 **노트북(데스크톱) 전용 면접 대비 모드**를 추가하기 위한 설계 문서입니다.
실제 구술 면접처럼 **질문만 보고 논스톱으로 답을 말하며 자동 녹음**한 뒤, 한 턴(기본 20문제)이 끝나면 **리뷰 모드에서 질문·모범답안·내 녹음본을 1번부터 비교**하고, **리뷰가 끝나면 녹음을 자동 삭제**하는 흐름을 목표로 합니다.

---

## 1. 핵심 원칙 및 제약

- **순수 연습 전용 (FSRS·저장 형식 불변)**
  - 면접 모드에서의 진행·건너뛰기·리뷰는 FSRS 복습 일정과 `data.json`, 동기화 파일, 마크다운 문제 노트를 일절 변경하지 않습니다.
  - 시작 설정의 최근 선택값(문제 수, 연계 방식 등)을 기억해야 한다면 동기화 대상이 아닌 기기 로컬 UI 저장소(`studyUi`)만 사용합니다.
- **노트북(데스크톱) 전용, 모바일 호환성 유지**
  - 플러그인의 `isDesktopOnly: false` 설정은 유지합니다.
  - 진입 UI는 `!Platform.isMobile`일 때만 표시하고, 녹음 API(`navigator.mediaDevices?.getUserMedia`, `MediaRecorder`)는 런타임 존재 여부를 검사해 모바일 환경에서 오류가 발생하지 않도록 방어합니다.
- **메모리 임시 녹음 & 자동 삭제**
  - 녹음본은 디스크나 보관함(Vault)에 쓰지 않고 세션 메모리의 `Blob` / `Blob URL`로만 유지합니다.
  - 리뷰 종료 또는 화면 이탈 시 모든 `Blob URL`을 `URL.revokeObjectURL()`로 해제하고 참조를 비워 잔여 파일을 남기지 않습니다.
- **아키텍처 경계 준수 (`CLAUDE.md`)**
  - `src/core/`: 순수 큐 생성·취약 필터·키워드 연계 로직 (`obsidian`·DOM·Web Storage import 금지)
  - `src/ui/`: 전체화면 오버레이 UI, 녹음기 래퍼, 진입 버튼 연결
  - 기존 [study-view.ts](../src/ui/study-view.ts)의 비대화를 막기 위해 면접 모드 UI와 녹음 로직은 별도 파일로 분리합니다.

---

## 2. 전체 상태 흐름

```mermaid
stateDiagram-v2
    [*] --> Setup: 면접 모드 진입 (데스크톱)
    Setup --> Practicing: 시작 (큐 생성 + 마이크 준비)
    Practicing --> Practicing: Enter (녹음 종료 → 다음 질문 + 자동 녹음)
    Practicing --> Practicing: R (현재 질문 재녹음)
    Practicing --> Practicing: Tab (수동 연계 질문 즉석 이어받기)
    Practicing --> Completed: 마지막 질문 Enter / 조기 종료 후 리뷰 선택
    Completed --> Reviewing: 리뷰 모드 들어가기 (1번부터)
    Reviewing --> Reviewing: 녹음 재생 / ← → 문제 이동
    Reviewing --> Cleanup: 리뷰 끝내기
    Completed --> Cleanup: 리뷰 없이 종료
    Practicing --> Cleanup: 강제 종료 (확인 후)
    Cleanup --> [*]: 마이크 해제 + 모든 Blob URL 자동 삭제
```

---

## 3. 단계별 상세 UX 설계

### 3.1 진입점 및 시작 설정 (`Setup`)

#### 진입 위치 (`!Platform.isMobile` 전용)
1. **대시보드(오늘) 상단 / 과목 카드**: 전체 또는 특정 과목으로 바로 면접 설정 열기
2. **문제 목록 페이지**: 현재 적용된 검색·과목·유형·취약·키워드 필터 결과 그대로 면접 모드 시작

#### 시작 설정 모달 항목
| 항목 | 선택지 | 기본값 | 설명 |
|---|---|---|---|
| **출제 범위** | 전체 / 취약만(못 암기·애매) / 자주 틀리는 문제 / 특정 과목 / 현재 필터 결과 | 진입 맥락에 따름 | 기존 [question-query.ts](../src/core/question-query.ts)의 `hasWeakRating`, [study-automation.ts](../src/core/study-automation.ts)의 `isLeech` 재활용 |
| **문제 수 (1턴)** | 10 / 20 / 30 / 전체 | **20문제** | 대상 문제가 설정 수보다 적으면 가용한 전체 출제 |
| **키워드 연계 방식** | **A. 자동 연계 큐** / **B. 수동 꼬리질문** / **일반 랜덤** | **A. 자동 연계 큐** | 아래 3.2절 참고 (A·B 모두 선택 가능) |
| **자동 녹음** | ON / OFF | **ON** | 질문 표시와 동시에 자동 녹음. 조용한 환경에서는 OFF 가능 |

- **사전 마이크 체크**: 자동 녹음이 ON인 상태에서 「면접 시작」을 누르면 `getUserMedia({ audio: true })`로 마이크 스트림을 먼저 확보합니다.
  - 권한 거부(`NotAllowedError`)나 마이크 없음(`NotFoundError`) 시 원인과 macOS 시스템 설정 경로(*시스템 설정 → 개인정보 보호 및 보안 → 마이크 → Obsidian*)를 안내하고, **「녹음 없이 시작」** 대안을 제공합니다.

---

### 3.2 키워드 연계 출제 방식 (A / B 선택 지원)

기존 [recommendation-engine.ts](../src/core/recommendation-engine.ts)의 `recommendQuestions` 점수 체계(직접 연결 `followUpIds` 우선 → 핵심 키워드 일치 → 보조 키워드 일치 → 같은 과목 → 문제 유형 흐름 `정의형 → 원리형 → 계산형 → 비교형 → 예외형 → 응용형`)를 그대로 활용합니다.

1. **A. 자동 연계 큐 (Automatic Chain)**
   - 시작 시 한 턴(예: 20문제)의 출제 목록을 **주제별 꼬리질문 묶음(클러스터)**으로 자동 편성합니다.
   - 동작 예시 (중립 예시):
     - 시드 1: *표본분산에서 자유도를 n-1로 나누는 이유* (`통계이론`)
     - ↳ 연계 1-1: *불편추정량의 정의와 조건* (핵심 키워드 일치)
     - ↳ 연계 1-2: *자유도가 신뢰구간 폭에 미치는 영향* (보조 키워드 + 응용형 흐름)
     - 시드 2: *편서풍이 중위도 기후에 미치는 영향* (`지리학`) …
   - 한 묶음은 기본 **최대 3문제(시드 1 + 연계 2)**로 제한해 한 주제에만 과도하게 쏠리지 않게 하며, 연계 후보가 없으면 바로 새 시드로 넘어갑니다.
   - 이미 큐에 들어간 문제는 중복 출제하지 않습니다.

2. **B. 수동 꼬리질문 (Manual Follow-up)**
   - 기본 큐는 무작위 셔플로 진행합니다.
   - 실전 면접 화면에서 현재 질문에 대해 **아직 출제되지 않은 키워드 연계 후보가 존재하면**, 화면 하단에 스포일러 없이 **「연계 질문 이어받기 (N)」** 버튼과 단축키(`Tab`)를 표시합니다.
   - 사용자가 답을 말한 뒤 `Enter` 대신 **`Tab`**(또는 버튼 클릭)을 누르면:
     - 현재 녹음을 저장하고,
     - 가장 점수가 높은 미출제 연계 질문을 **바로 다음 위치에 삽입**해 즉시 출제합니다.
   - *(선택적 유연성)* A(자동 연계 큐)로 진행 중이더라도 묶음의 마지막 질문에 남은 연계 후보가 있으면 동일하게 `Tab`으로 더 파고들 수 있게 지원합니다.
   - **`Tab` 삽입 규칙 (A·B 공통)**
     - `Tab`으로 끼워 넣은 질문은 **1턴 문제 수에 포함되지 않는 추가 질문**입니다. 진행 표시는 `3 / 20 (+1)`처럼 추가분을 따로 보여 주고, 원래 예정된 20문제는 그대로 모두 출제합니다.
     - `maxChainLength`(기본 3)는 시작 시 자동 편성에만 적용합니다. `Tab`은 사용자가 직접 고른 깊이 파기이므로 묶음 길이 제한을 받지 않습니다.
     - 큐 뒤쪽에 이미 예정된 문제를 당겨온 경우에는 새로 추가한 것이 아니라 순서만 바꾼 것이므로 `(+N)`에 포함하지 않습니다.

3. **일반 랜덤 (Random)**
   - 연계 없이 대상 범위에서 단순 셔플하여 1턴 분량을 출제합니다.

---

### 3.3 실전 면접 화면 (`Practicing`) — 질문만 표시

- **전체화면 구현**
  - 기본: `document.body` 최상위에 `position: fixed; inset: 0` 검정(`#000000`) 오버레이를 띄워 Obsidian 사이드바·탭바·리본을 즉시 가립니다 (macOS 전체화면 스페이스 전환 지연 없음).
  - 보조 (2차 범위): 우측 상단 버튼 또는 `F` 키로 브라우저/Electron OS 전체화면(`requestFullscreen()`) 토글 지원.
    - OS 전체화면 상태에서는 브라우저가 첫 `Esc`를 가로채 전체화면만 해제하고, 페이지에 `keydown`이 오지 않을 수 있습니다. 따라서 **첫 `Esc` = 전체화면 해제, 그다음 `Esc` = 종료 확인창**으로 동작을 정의하고, 하단 힌트에도 그렇게 안내합니다.
  - 오버레이는 진입한 화면의 `contentEl.ownerDocument.body`에 붙입니다 (전역 `document` 대신 사용해 별도 창으로 띄운 경우에도 올바른 창에 표시).
- **키 입력·포커스 관리**
  - 기존 `study-view`의 단축키는 `contentEl`에만 등록되어 있어 `body`에 붙인 오버레이는 받지 못합니다. 오버레이가 **자기 문서에 capture 단계 `keydown` 리스너**를 직접 등록하고, 처리한 키는 `preventDefault()` + `stopPropagation()`으로 Obsidian 단축키(명령 팔레트, 탭 전환 등)로 새지 않게 막습니다. 리스너는 정리 시 반드시 해제합니다.
  - **단축키는 `event.key`가 아닌 `event.code`로 판별합니다.** 한글 입력 상태에서는 `R`이 `event.key === "ㄱ"`로 들어오기 때문입니다. (`KeyR`, `KeyF`, `KeyP`, `Space`, `Enter`, `NumpadEnter`, `Tab`, `Escape`, `ArrowLeft`, `ArrowRight`, `BracketLeft`, `BracketRight`) 한글 조합 중(`event.isComposing`)인 키는 무시합니다.
  - `Tab`은 기본 포커스 이동을 막고(`preventDefault`) 연계 질문 동작에만 씁니다. 오버레이가 열려 있는 동안 포커스는 오버레이 안에만 머물도록 가둡니다(focus trap).
  - 버튼에 포커스가 있을 때 `Enter`·`Space`가 **버튼 클릭과 단축키로 두 번 실행되지 않도록**, 단축키 처리 후 `preventDefault()`하고 버튼 클릭 핸들러와 같은 함수를 `isTransitioning` 가드로 감쌉니다.
- **화면 요소 (최소화)**
  - **상단 바 (아주 낮은 시각적 비중)**: `3 / 20` 진행 표시, 연계 질문일 때만 작은 배지(`↳ 연계 질문`), 우측에 `전체화면(F)` · `여기까지 하고 리뷰` · `닫기(Esc)` 버튼.
  - **중앙 영역**: **질문 제목 + 질문 본문만 크게 표시.** 모범답안, 핵심 키워드, 편집 버튼, FSRS 정보는 전혀 표시하지 않습니다.
  - **하단 상태 바**:
    - 녹음 중 표시: 빨간 상태 점 + 현재 질문 녹음 경과 시간(`0:24`) + 실시간 마이크 입력 레벨 바(작은 5~7칸 막대, 2차 범위)
    - 짧은 조작 힌트: `Enter 녹음 종료 후 다음 질문 · R 다시 녹음` (+ 수동 연계 후보가 있으면 `· Tab 연계 질문 이어받기 (N)`)
- **키보드 중심 루프**
  - **`Enter`**:
    1. 현재 질문의 `MediaRecorder` 정지 및 `Blob` 수집 완료 대기 (`onstop` Promise)
    2. `{ questionId, order, blob, url, durationMs, linkMeta }` 저장
    3. 다음 질문이 있으면 즉시 전환 후 **자동 녹음 재시작**
    4. 마지막 질문이면 마이크 스트림 해제 후 **완료 화면(`Completed`)**으로 전환
  - **`R`**: 현재 녹음을 버리고 같은 질문에서 0초부터 재녹음
  - **`Tab`**: (연계 후보가 있을 때) 현재 녹음 저장 후, 연계 질문을 바로 다음 순서에 끼워 넣어 즉시 출제
  - **`Esc`**: 실수 종료 방지 확인창 표시 — `지금까지 녹음한 N문제로 리뷰하기` / `녹음 버리고 종료` / `계속 진행`

---

### 3.4 턴 완료 화면 (`Completed`)

- 마지막 질문에서 `Enter`를 누르는 즉시 **마이크 스트림을 완전히 종료(`track.stop()`)**하여 OS 마이크 사용 표시를 끕니다.
- 화면 중앙 카드에 세션 요약을 표시합니다:
  - 예: `면접 연습 완료`
  - `20문제 완료 · 녹음 20개 · 총 답변 시간 14분 32초`
- 액션 버튼:
  - **`리뷰 모드로 들어가기`** (기본 강조 버튼, `Enter`로 즉시 진입)
  - `리뷰 없이 종료 (녹음 삭제)`

---

### 3.5 리뷰 모드 (`Reviewing`) — 1번부터 질문·답 + 내 녹음 비교

- 항상 **1번 문제부터 순서대로** 시작합니다.
- **상단 네비게이션 스트립**
  - `1` ~ `20` 문제 번호 버튼(가로 스크롤 가능).
  - 각 번호에 녹음 길이(예: `0:42`)와 확인 여부(`reviewed`: 해당 문제 화면을 한 번이라도 연 경우 true) 표시, 키워드 연계로 묶인 문제들은 시각적으로 연결 표시(`↳`).
  - 상단 우측에 **`리뷰 끝내기`** 버튼 고정.
- **본문 레이아웃: 위 질문 / 아래 모범답안**
  1. **질문 카드 (상단)**
     - 과목 · 문제 유형 · 연계 질문인 경우 연결 사유 표시 (예: `↳ 이전 질문과 연계 · 핵심 키워드: 불편추정량`)
     - 질문 제목 및 본문 (`MarkdownRenderer.render` 사용)
  2. **내 답변 녹음 플레이어 (질문과 답 사이 또는 하단 고정 바)**
     - **「내 녹음 듣기」 재생/일시정지 버튼** (클릭 또는 `Space` / `P`)
     - 진행 시크바 + 현재 시간 / 전체 시간 (`0:12 / 0:48`)
     - `−5초` / `+5초` 점프, 배속 토글 (`1.0x` → `1.25x` → `1.5x`, 2차 범위)
     - 시크바·시간 표시는 `<audio>.duration`이 아닌 녹음 시 직접 잰 `durationMs`를 기준으로 합니다 (4.4절 webm 길이 문제 참고).
     - 녹음 없이 진행했거나 녹음 실패한 문제는 `녹음 없음`으로 표시
  3. **모범 답안 카드 (하단)**
     - 모범 답안 전체 (`MarkdownRenderer.render`, 수식·코드·표 모두 지원)
     - **핵심 키워드 / 보조 키워드 칩**: 녹음본을 들으면서 빠뜨린 키워드가 있는지 대조 확인 (기존 키워드 의미 모달 연결 가능)
- **키보드 조작**
  - `Space` / `P`: 내 녹음 재생 / 일시정지
  - `←` / `→`: 이전 / 다음 문제로 이동 (이동 시 재생 중인 오디오 자동 정지)
  - `Enter`: 다음 문제로 이동 (마지막 문제에서는 리뷰 종료 확인 안내)
  - `[` / `]`: 5초 뒤로 / 앞으로
  - `S`: 재생 배속 바꾸기 (`1.0x` → `1.25x` → `1.5x`)
  - `1`~`9`: 키워드 언급 체크를 켰을 때 N번째 핵심 키워드의 「언급?」 켜기·끄기 (버튼에 `aria-keyshortcuts`·툴팁으로 번호 표시)
  - `F`: OS 전체화면 켜기·끄기

---

### 3.6 리뷰 종료 및 자동 삭제 (`Cleanup`)

- 다음 중 하나가 발생하면 반드시 정리 함수를 실행합니다:
  1. 리뷰 모드에서 **「리뷰 끝내기」** 클릭
  2. 완료 화면에서 **「리뷰 없이 종료」** 클릭
  3. 실전/리뷰 중 `Esc` 확인 후 종료
  4. Obsidian 탭 닫힘(`onClose`) 또는 창 언로드(`pagehide`)
  5. **플러그인 비활성화·업데이트·재시작(`Plugin.onunload`)** — 마이크가 켜진 채 남거나 오버레이 DOM이 고아로 남지 않도록, 플러그인이 현재 열린 면접 세션을 하나 들고 있다가 `onunload`에서 정리 함수를 호출합니다.
- 정리 함수는 **여러 번 호출돼도 안전(idempotent)**해야 합니다 (예: `Esc` 종료 직후 `onClose`가 또 불리는 경우).
- **정리 절차**:
  1. 재생 중인 `<audio>` 정지 및 `src` 초기화
  2. `MediaRecorder` 정지 및 `MediaStream`의 모든 트랙 `track.stop()`
  3. `AudioContext` 닫기 (`audioContext.close()`)
  4. 저장된 모든 녹음 항목에 `URL.revokeObjectURL(item.url)` 호출 후 배열 비우기
  5. `document.fullscreenElement`가 오버레이면 `document.exitFullscreen()` 호출
  6. 오버레이의 `keydown`·`pagehide` 등 등록한 리스너 해제
  7. `ownerDocument.body`에서 오버레이 제거 및 진입 전 포커스 요소로 포커스 복원
- **실수 방지**: 녹음 데이터가 1개 이상 남아 있을 때 `Esc` 또는 닫기 버튼 클릭 시 *"리뷰를 끝내면 이번 세션의 녹음 N개가 모두 삭제됩니다."* 확인 프롬프트를 1회 표시합니다.

---

## 4. 기술 설계 및 코드 구조

### 4.1 신규/수정 파일 계획 (`src/` 3계층 유지, 하위 폴더 미생성)

| 파일 | 계층 | 역할 |
|---|---|---|
| `src/core/interview-queue.ts` | Core (신규) | 취약 필터링, 랜덤 셔플, **A. 자동 연계 체인 빌더**, **B. 수동 연계 후보 선택** (순수 함수) |
| `src/ui/interview-recorder.ts` | UI (신규) | `getUserMedia`, `MediaRecorder`, `AnalyserNode` 레벨 미터, 안전한 정지 및 메모리 해제 |
| `src/ui/interview-overlay.ts` | UI (신규) | 시작 설정 모달, 전체화면 실전 화면, 완료 화면, 리뷰 모드 UI 및 키보드 단축키 관리 |
| `src/ui/progress-pages.ts` | UI (수정) | 대시보드·과목 카드에 데스크톱 전용 「면접 모드」 진입 버튼 추가 |
| `src/ui/question-list-page.ts` | UI (수정) | 문제 목록 액션 영역에 데스크톱 전용 「현재 목록으로 면접 모드」 버튼 추가 |
| `src/ui/study-page-context.ts` / `src/ui/study-view.ts` | UI (소폭 수정) | 오버레이 실행 핸들러 연결 및 `onClose` 시 열려 있는 면접 오버레이 강제 정리 |
| `src/main.ts` | 진입점 (소폭 수정) | 열린 면접 세션 참조 보관, `onunload`에서 정리 함수 호출 |
| `styles.css` | Styles (수정) | 면접 모드 전용 섹션 추가 (기존 어두운 레이어 토큰 재사용, `!important` 미사용) |

---

### 4.2 핵심 데이터 모델

```ts
// src/core/interview-queue.ts
export type InterviewScope = "all" | "weak" | "leech" | "subject" | "filtered";
export type InterviewLinkMode = "auto-chain" | "manual-followup" | "random";

export interface InterviewLinkMeta {
  fromQuestionId: string;
  reasons: string[];       // 예: ["직접 연결"] 또는 ["핵심 키워드 2개 일치", "같은 과목"]
  matchedKeywords: string[];
}

export interface InterviewQueueItem {
  questionId: string;
  linkMeta: InterviewLinkMeta | null;
}

export interface InterviewConfig {
  scope: InterviewScope;
  subject?: string;
  questionIds?: string[];  // scope === "filtered"일 때 사용
  count: number | "all";   // 기본 20
  linkMode: InterviewLinkMode;
  maxChainLength: number;  // A 모드 묶음 최대 길이 (기본 3: 시드 1 + 연계 2)
  autoRecord: boolean;     // 기본 true
}
```

```ts
// src/ui/interview-overlay.ts
export type InterviewPhase = "practicing" | "completed" | "reviewing";

export interface InterviewRecording {
  blob: Blob;
  url: string;             // URL.createObjectURL(blob) — 종료 시 revoke 필수
  mimeType: string;
  durationMs: number;      // 녹음 시작~정지를 직접 잰 값. 재생 UI의 기준 길이
}

export type InterviewRecordingStatus =
  | "recorded"             // 정상 녹음
  | "skipped"              // 자동 녹음 OFF 또는 「녹음 없이 시작」
  | "failed";              // 마이크 끊김·recorder 오류 등

// 출제된 질문 1개 = 항목 1개. 큐 순서 그대로 리뷰합니다.
export interface InterviewSessionItem {
  questionId: string;
  order: number;
  linkMeta: InterviewLinkMeta | null;
  extra: boolean;          // Tab으로 끼워 넣은 추가 질문 여부 (진행 표시 `+N`)
  recording: InterviewRecording | null;   // status !== "recorded"면 null
  recordingStatus: InterviewRecordingStatus;
  reviewed: boolean;       // 리뷰 모드에서 해당 문제를 연 적이 있는지
}
```

- `R`(재녹음) 시 기존 `recording.url`을 즉시 `revokeObjectURL`한 뒤 새 녹음으로 교체합니다.

---

### 4.3 키워드 연계 큐 알고리즘 (`src/core/interview-queue.ts`)

1. **대상 풀 필터링 (`selectInterviewPool`)**
   - `all`: 전체 등록 문제
   - `weak`: `hasWeakRating(review)` (`Again` 또는 `Hard`), 부족 시 경고 문구 표시
   - `leech`: `isLeech(review)`
   - `subject`: `question.subject === config.subject`
   - `filtered`: 전달받은 `questionIds`
2. **A. 자동 연계 체인 (`buildInterviewQueue` — `linkMode === "auto-chain"`)**
   - 대상 풀을 Fisher-Yates 셔플하여 시드 후보 리스트 구성
   - 결과 큐가 목표 문제 수(`count`)에 도달할 때까지 반복:
     1. 아직 미사용인 시드 문제 1개를 꺼내 큐에 추가 (`linkMeta: null`)
     2. 현재 묶음 길이가 `maxChainLength`(기본 3) 미만이고 목표 수 미만인 동안:
        - `recommendQuestions(current, remainingPool, reviews, fsrs, { limit: 3 })` 호출
        - 아직 큐에 없는 최상위 추천 문제가 있으면 바로 뒤에 추가하고 `linkMeta`에 일치 키워드·사유 기록
        - 없으면 현재 묶음 종료 후 다음 시드로 이동
   - **연계 풀 범위 정책**: `weak`나 `subject` 범위로 시작했을 때는 **해당 범위 안에서 먼저 연계 후보를 찾고**, 없을 때만 멈춰서 사용자가 고른 필터(예: 취약만)가 깨지지 않도록 보장합니다.
3. **B. 수동 꼬리질문 (`findManualFollowUp`)**
   - 현재 질문 `current` 기준으로 `recommendQuestions`를 호출하되, 이미 출제 완료되었거나 큐 앞쪽에 예정된 ID는 제외
   - 반환된 후보 수 `N`을 실전 화면 하단에 `Tab 연계 질문 이어받기 (N)`으로 표시
   - 사용자가 `Tab`을 누르면 1순위 후보를 `queue.splice(currentIndex + 1, 0, nextItem)`으로 삽입 (이미 큐 뒤쪽에 있던 문제라면 중복 추가하지 않고 앞으로 당겨옴)

---

### 4.4 녹음기 설계 및 엣지케이스 대응 (`src/ui/interview-recorder.ts`)

- **MIME 타입 협상 순서**:
  1. `audio/webm;codecs=opus`
  2. `audio/webm`
  3. `audio/mp4`
  4. 브라우저 기본값 (`""`)
- **마이크 스트림 유지 전략**:
  - 20문제 동안 매 질문마다 `getUserMedia`를 새로 요청하면 지연·잡음·권한 팝업 문제가 생길 수 있으므로, **실전 시작 시 `MediaStream`을 1회 획득해 유지**하고, 질문마다 `MediaRecorder` 인스턴스만 새로 생성/정지합니다.
  - 실전이 끝나 `Completed` 화면으로 넘어가는 시점에 `MediaStream` 트랙을 즉시 `stop()`합니다.
- **메모리 사용량 추정**:
  - Opus 음성 녹음(약 32kbps) 기준 1분당 약 240KB → 20문제 × 1분 = **약 4.8MB** (데스크톱 RAM 기준 무시 가능한 수준).
- **webm 재생 길이 문제 (Chromium/Electron)**:
  - `MediaRecorder`가 만든 webm에는 길이 메타데이터가 없어 `<audio>.duration`이 `Infinity`로 나오고, 시크바·`±5초`·`0:12 / 0:48` 표시가 깨집니다.
  - 대응: ① 화면의 전체 길이·시크바 비율은 직접 잰 `durationMs`를 사용합니다. ② 리뷰에서 녹음을 처음 불러올 때 `loadedmetadata` 후 `duration === Infinity`면 `currentTime = 1e9`로 보냈다가 `durationchange`를 받으면 `currentTime = 0`으로 되돌려 브라우저가 실제 길이를 계산하게 합니다. ③ 그래도 이동이 안 되면 `±5초`·시크바 이동 값을 `durationMs` 범위로 제한합니다.
  - `recorder.start(1000)`처럼 timeslice를 주어 조각 단위로 수집하면, 녹음 도중 오류가 나도 그때까지의 데이터는 남습니다.
- **주요 엣지케이스 방어**:
  - **질문 뜨자마자 바로 `Enter` 연타**: `isTransitioning` 가드 플래그로 중복 전환 방지. 녹음 시작 직후(`state !== "recording"` 또는 200ms 미만) 종료 요청이 와도 안전하게 처리.
  - **녹음 중 마이크 연결 해제 (블루투스 이어폰 끊김 등)**: `track.onended` / `recorder.onerror` 감지 시 녹음 오류 안내 토스트를 띄우고, 면접 흐름 자체는 멈추지 않도록 `녹음 없음` 상태로 계속 진행 가능하게 유지.
  - **다른 앱으로 창 전환**: `visibilitychange`에서 녹음을 강제로 날리지 않고 계속 유지하되, 탭 자체가 닫힐 때(`onClose`)만 강제 정리.

---

### 4.5 시각 디자인 가이드 (`styles.css`)

`CLAUDE.md`의 **검정 바탕 어두운 레이어 UI** 규칙을 그대로 따릅니다.
- 배경: `#000000` (실전 질문 화면은 완전 몰입용 순검정)
- 카드/플레이어 패널: `--mia-panel` (`#111216`), 둥근 모서리 `22px`, `--mia-shadow`
- 버튼/컨트롤: `--mia-control` (`#191B21`), 둥근 모서리 `14px`, `--mia-shadow-small`
- 시크바/진행 트랙/눌린 상태: `--mia-shadow-inset`
- 녹음 중 표시 점: 절제된 붉은 포인트 색 + 부드러운 펄스 애니메이션 (`prefers-reduced-motion: reduce`에서는 고정)
- 텍스트 대비 4.5:1 이상, 외부 글꼴 미사용, 새 `!important` 금지

---

## 5. 구현 단계

핵심 경험("질문 → 녹음 → 리뷰 → 삭제")을 먼저 완성하고, 부가 기능은 뒤로 미뤄 위험을 줄입니다.

| 단계 | 범위 |
|---|---|
| **1차 (핵심)** | 시작 설정 모달, 출제 범위 5종, 자동 연계 / 수동 꼬리질문(`Tab`) / 랜덤, 검정 오버레이 실전 화면, 자동 녹음·`Enter`·`R`·`Esc`, 완료 화면, 리뷰 모드(재생/일시정지, 시크바, `±5초`, `←`/`→`), 자동 삭제·정리(`onunload` 포함), 키 입력·포커스 관리, webm 길이 대응 |
| **2차 (부가)** | OS 전체화면(`F`) 및 2단계 `Esc`, 실시간 마이크 입력 레벨 바(`AnalyserNode`·`AudioContext`), 재생 배속 토글, 시작 설정 최근 선택값 기억(`studyUi`) |

---

## 6. 검증 및 테스트 계획

### 6.1 자동화 테스트 (Vitest)
- `tests/interview-queue.test.ts` (신규):
  - `weak` / `leech` / `subject` / `filtered` 범위별 필터링 정확성
  - `auto-chain` 모드에서 직접 연결(`followUpIds`) 우선순위, 키워드 일치 묶음 구성, `maxChainLength` 제한, 중복 출제 방지 검증
  - `manual-followup` 모드에서 이미 지난 문제 제외 및 뒤쪽 예정 문제 끌어오기 검증
  - `Tab` 삽입분이 1턴 문제 수에 포함되지 않고(`extra: true`), 당겨온 문제는 `extra`로 세지 않는지 검증
  - 대상 문제가 0개이거나 20개 미만일 때의 경계 동작 검증
- 기존 전체 검증: `npm run verify:full` (타입체크, `tests/architecture.test.ts` 계층 규칙, 프로덕션 번들 빌드 포함) 통과 확인

### 6.2 수동 QA 체크리스트 (macOS 노트북 Obsidian)
1. **마이크 권한**: 최초 허용 시 정상 녹음 / 권한 거부 시 안내 문구 및 「녹음 없이 시작」 동작
2. **실전 몰입 루프**: 질문만 보이는지, `Enter` 1회로 녹음 정지 + 즉시 다음 질문 + 자동 녹음 재시작이 끊김 없이 이어지는지
3. **키워드 연계 A / B**: A 모드에서 연계 묶음이 정상 구성되는지, B 모드에서 `Tab`으로 즉석 꼬리질문이 스포일러 없이 이어지는지
4. **완료 → 리뷰 모드**: 20문제 완료 즉시 맥 상단 마이크 표시등이 꺼지는지, 리뷰가 1번부터 열리고 위 질문 / 아래 답 + 내 녹음 재생(배속·시크바)이 정상 동작하는지
5. **자동 삭제**: 리뷰 종료 / `Esc` 취소 / 탭 닫기 후 오디오 재생 불가 및 메모리 해제 확인, 보관함에 임시 파일이 남지 않는지 확인
6. **모바일 회귀**: 모바일 뷰포트/환경에서 면접 모드 진입 버튼이 숨겨지고 기존 학습 화면에 영향이 없는지 확인
7. **한글 입력 상태 단축키**: 입력기를 한글로 둔 채 `R`·`P`·`[`·`]`가 정상 동작하는지, `Tab`으로 포커스가 오버레이 밖으로 나가지 않는지, 버튼 포커스 상태에서 `Enter`가 두 번 실행되지 않는지 확인
8. **녹음 길이 표시**: 리뷰에서 시크바·`±5초`·`0:12 / 0:48`이 `Infinity` 없이 정상 표시되는지 확인
9. **플러그인 종료 정리**: 실전 중 플러그인을 끄거나 Obsidian을 다시 불러올 때 마이크 표시등이 꺼지고 오버레이가 남지 않는지 확인
