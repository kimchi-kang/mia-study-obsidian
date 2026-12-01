# 면접 연습 온디바이스 로컬 AI TTS 설계안 (수퍼톤 Supertonic 3 데스크톱 탑재)

> [!WARNING]
> **보류 (2026-12-01)**: 면접 질문 읽기는 OS 기본 음성(`window.speechSynthesis`)을 계속 쓰기로 결정해 이 설계는 진행하지 않습니다. 이 안의 수식 낭독 정제(4.1)는 OS 음성용으로 따로 구현했습니다(`speakableMath`, `src/core/interview-queue.ts`). 나중에 로컬 AI 음성을 다시 검토할 때 참고용으로 남겨 둡니다.

Major Study `1.10.6`(2026-12-01 코드 기준)의 면접 연습 모드([INTERVIEW-MODE-V2-DESIGN.md](./INTERVIEW-MODE-V2-DESIGN.md))에서 기본 `window.speechSynthesis`의 기계적인 한국어 발음 한계를 해결하기 위해, 국내 음성 AI 전문 기업 **수퍼톤(Supertone)**의 오픈소스 온디바이스 모델인 **`Supertonic 3`를 데스크톱 Obsidian 내부에서 직접 구동**하는 상세 구현 설계서입니다.

> **읽는 법**: 지연 시간·용량·메모리 수치는 공개 자료와 비슷한 모델에서 짐작한 **추정값**이며 아직 측정하지 않았습니다. 구현 전에 확인할 것은 [10. 미확인 항목](#10-미확인-항목-구현-전-확인)에 모았습니다.

---

## 1. 왜 `Supertonic 3` 온디바이스 방식인가? (핵심 설계 목표)

1. **회원가입·카드 등록·API 키 없음, 사용량 제한 없음**:
   - 클라우드 TTS의 무료 사용량 제한이나 가입·카드 인증 절차 없이, **모델을 한 번 내려받으면 횟수 제한 없이 합성**합니다.
2. **국산 신경망 모델 기반의 자연스러운 한국어 면접관 발음 (`44.1kHz`)**:
   - `Supertonic 3`(~99M 파라미터)는 한국어(`ko`)와 영어를 동시에 지원하는 온디바이스 신경망 TTS로, 한국어 조사·연음·영문 약어 억양이 OS 내장 음성보다 자연스러울 것으로 기대합니다(실제 비교 청취는 미확인).
   - 기본 화자 프리셋 **10종(`M1~M5` 남성 5종 · `F1~F5` 여성 5종)**을 제공하며, 합성 단계에서 발화 속도(`speed`)를 직접 조절해 배속 변경 시에도 음정 왜곡이 없습니다.
3. **질문 텍스트 외부 전송 없음 (오프라인 동작)**:
   - 최초 모델 파일 다운로드 이후에는 **비행기 모드(오프라인)**에서도 동작하며, 질문 텍스트는 외부 서버로 보내지 않습니다(`README.md`의 무전송 원칙 유지). 외부 통신은 모델 내려받기 때 Hugging Face로 가는 요청뿐입니다.
4. **Obsidian 3파일 배포 원칙 & 보관함 동기화 무오염**:
   - 플러그인 배포본(`main.js` · `styles.css` · `manifest.json`)에는 모델 가중치와 WASM 바이너리를 넣지 않습니다. `onnxruntime-web`의 JS 부분만 `main.js`에 번들합니다(이유는 [3.4](#34-내려받은-코드-실행-정책-검토) 참고). 현재 `main.js`는 약 1.1MB입니다.
   - 모델 파일(약 270~300MB, 추정)은 보관함(`.obsidian`) 내부가 아닌 **OS 사용자 캐시 폴더**에 격리 저장하여 **iCloud · Syncthing · Obsidian Sync 동기화 용량을 전혀 잡아먹지 않고**, 같은 PC의 여러 보관함에서 한 번 받은 모델을 함께 공유합니다.
5. **대기 시간 최소화 (워커 비동기 추론 + 다음 질문 프리페치 + 폴백)**:
   - 추론 연산을 별도 **Web Worker(`WebGPU` 우선, `WASM SIMD` 폴백)**로 분리해 면접 화면과 마이크 레벨 미터가 멈추지 않게 합니다.
   - 현재 질문에 답변하는 동안 다음 질문을 미리 합성해 두어 문제 전환 때 바로 재생합니다. 모델 미설치 환경과 휴대폰·태블릿에서는 기존 `기기 기본 음성`을 씁니다.

---

## 2. 전체 아키텍처 및 3계층 분리 계획

`tests/architecture.test.ts`가 강제하는 `core` → `services` → `ui` 계층 경계(하위 폴더 미생성, `core/`의 Obsidian·Node·스토리지 무의존, `\blocalStorage\b` 금지)를 엄격히 준수합니다.

```mermaid
flowchart TD
    subgraph Core["src/core/ (순수 로직 · 외부 의존 0)"]
        C1["supertonic-model.ts (신규)<br/>- 고정 버전 매니페스트 & SHA-256 해시 목록<br/>- NFKD 한글 자모 분해 & &lt;ko&gt; 토크나이저<br/>- 문장 분할 & Float32→44.1kHz WAV 인코더<br/>- 인라인 수식·기호 한국어 발음 정제"]
        C2["interview-queue.ts (수정)<br/>- InterviewPreferences에 ttsEngine / supertonicVoice 확장<br/>- speakableMarkdown에 수식·기호 정제 연결"]
    end

    subgraph Services["src/services/ (데스크톱 파일 캐시 · 무결성 검증)"]
        S1["supertonic-storage.ts (신규)<br/>- OS 캐시 경로 계산 (보관함 외부 격리)<br/>- Hugging Face + WASM 원자적 다운로드(.part → rename)<br/>- SHA-256 검증 · 진행률 콜백 · 중단(Abort) · 전체 삭제"]
    end

    subgraph UI["src/ui/ (워커 추론 · 오디오 재생 · 면접 모달)"]
        U1["supertonic-engine.ts (신규)<br/>- Web Worker 내 onnxruntime-web 구동 (WebGPU → WASM)<br/>- 4단계 ONNX 추론 (duration → encoder → vector → vocoder)<br/>- 인메모리 LRU 오디오 캐시 & 유휴 시 메모리 해제"]
        U2["interview-speaker.ts (확장)<br/>- InterviewSpeakerLike에 prefetch?(text) 추가<br/>- SupertonicInterviewSpeaker + OS 폴백 래퍼"]
        U3["interview-overlay.ts (수정)<br/>- 데스크톱 면접 설정 모달: 모델 받기/진행바/삭제/화자 선택<br/>- 마이크 획득 중 1번 질문 & 답변 중 다음 질문 prefetch"]
    end

    U3 --> U2
    U3 --> S1
    U2 --> U1
    U1 --> S1
    U1 --> C1
    S1 --> C1
    C2 --> C1
```

### 변경·신규 파일 일람

| 파일 경로 | 계층 | 구분 | 핵심 책임 |
|---|---|---|---|
| `src/core/supertonic-model.ts` | `core` | **신규** | 모델 에셋 매니페스트(파일명·크기·SHA-256), `NFKD` 유니코드 자모 토크나이징(`unicode_indexer.json` 매핑), 장문 문장 분할, `Float32Array(44.1kHz)` → RIFF WAV 패킹, 수식 발음 정제 |
| `src/core/interview-queue.ts` | `core` | 수정 | `InterviewPreferences`에 `ttsEngine: "os" \| "supertonic"`, `supertonicVoice: SupertonicVoiceId`(`M1~M5`, `F1~F5`, 기본 `M1`) 추가 |
| `src/services/supertonic-storage.ts` | `services` | **신규** | 데스크톱(`node:os`, `node:fs/promises`, `node:crypto`, Obsidian `requestUrl`) 기반 OS 캐시 폴더 설치 상태 확인, 이어받기 가능한 원자적 다운로드, SHA-256 무결성 검증, 모델 삭제 |
| `src/ui/supertonic-engine.ts` | `ui` | **신규** | `main.js`에 번들된 `onnxruntime-web` JS + 캐시 폴더의 WASM·4개 `.onnx` 세션 로드, Blob URL inline worker 생성, Web Worker 비동기 추론, 최근 40문항 LRU 메모리 캐시, 세션 종료 시 메모리 반환(`dispose`) |
| `src/ui/interview-speaker.ts` | `ui` | 수정 | `SupertonicInterviewSpeaker` (`HTMLAudioElement` 재생 + `prefetch`) 및 추론 실패 시 `InterviewSpeaker`(OS 음성)로 자동 전환하는 `FallbackInterviewSpeaker` |
| `src/ui/interview-overlay.ts` | `ui` | 수정 | 데스크톱(`!Platform.isMobile`) 전용 엔진 선택·다운로드 진행 UI·보이스 선택·미리 듣기 및 실전 다음 문항 프리페치 연동 |
| `CREDITS.md` / `THIRD-PARTY-NOTICES.txt` | 문서 | 수정 | `onnxruntime-web`(MIT) 번들 고지 및 선택 다운로드 모델(`Supertone Supertonic 3`, OpenRAIL-M / 코드 MIT) 출처 명시 |

---

## 3. 에셋 구성 및 보관함 외부 OS 캐시 격리 설계 (`supertonic-storage.ts`)

### 3.1 왜 `.obsidian` 폴더가 아닌 OS 캐시 폴더에 저장하는가?
- 많은 사용자가 보관함 전체(숨김 폴더 `.obsidian` 포함)를 iCloud Drive, Syncthing, Remotely Save, Git 등으로 동기화합니다.
- 약 280MB(추정)에 달하는 AI 가중치를 보관함 안에 넣으면 **클라우드 용량 낭비·모바일 동기화 병목·파일 충돌**이 발생합니다.
- 따라서 데스크톱 Electron이 기본 제공하는 `node:os` / `node:path` (`esbuild.config.mjs`에서 이미 `node:*` external 허용됨)를 사용해 **OS 표준 로컬 캐시 경로**에 저장합니다:
  - **macOS**: `~/Library/Caches/mia-study/supertonic-3-v1/`
  - **Windows**: `%LOCALAPPDATA%\mia-study\Cache\supertonic-3-v1\` (없으면 `os.homedir() + \AppData\Local\...`)
  - **Linux**: `${XDG_CACHE_HOME:-~/.cache}/mia-study/supertonic-3-v1/`
- **장점 3가지**:
  1. 보관함 동기화 트래픽 **0 바이트**
  2. 한 컴퓨터에 보관함이 여러 개여도 **최초 1번만 내려받으면 모든 보관함에서 즉시 사용 가능**
  3. BRAT으로 플러그인을 업데이트해도 모델이 지워지지 않음

### 3.2 내려받는 고정 에셋 목록 (버전·해시 고정)
공식 Hugging Face 저장소(`Supertone/supertonic-3`, 특정 커밋 리비전 해시 고정)의 모델 파일과, `main.js`에 번들한 `onnxruntime-web`과 **같은 버전의** WASM 바이너리만 내려받습니다. JS 파일은 내려받지 않습니다.

```text
supertonic-3-v1/
├── manifest.json                         # 설치 완료 버전 및 전체 파일 무결성 확인용 마커
├── runtime/
│   └── ort-wasm-simd-threaded.jsep.wasm  # WebGPU/WASM 추론 바이너리 (~22MB 추정 · 번들 JS와 같은 버전 · SHA-256 검증)
├── onnx/
│   ├── tts.json                          # 모델 하이퍼파라미터 설정 (sample_rate: 44100 등)
│   ├── unicode_indexer.json              # NFKD 코드포인트 → 토큰 ID 매핑 테이블
│   ├── duration_predictor.onnx           # 음소 길이·리듬 예측기
│   ├── text_encoder.onnx                 # 텍스트 + 화자 스타일 인코더
│   ├── vector_estimator.onnx             # Flow-matching 음향 잠재벡터 생성기 (핵심 모델)
│   └── vocoder.onnx                      # 잠재벡터 → 44.1kHz 파형 변환 보코더
└── voice_styles/
    ├── M1.json ~ M5.json                 # 남성 면접관 프리셋 임베딩 5종
    └── F1.json ~ F5.json                 # 여성 면접관 프리셋 임베딩 5종
```

> **왜 JS는 번들하고 WASM만 내려받는가?** → [3.4](#34-내려받은-코드-실행-정책-검토)

### 3.3 안전한 원자적 다운로드 및 무결성 검증 절차
1. 각 파일을 내려받을 때 최종 경로가 아닌 `<파일명>.part` 임시 파일로 먼저 기록합니다.
2. 다운로드 직후 `node:crypto`의 `createHash("sha256")`으로 매니페스트에 박힌 **고정 SHA-256 해시와 대조**합니다(해시 불일치 시 즉시 `.part` 폐기 후 오류 보고 — 변조·손상 파일 로드 원천 차단).
3. 검증 통과 시 `fs.rename`으로 본 파일명으로 교체합니다.
4. 네트워크가 중간에 끊기거나 사용자가 `취소`를 눌러도, 다음에 다시 누르면 **이미 해시가 검증된 파일은 건너뛰고 남은 파일부터 이어받습니다.**
5. 모든 파일 검증이 끝난 맨 마지막에만 `manifest.json` 완료 마커를 기록합니다.

### 3.4 내려받은 코드 실행 정책 검토

처음 안은 `ort.webgpu.min.js`(JS)까지 캐시 폴더에 내려받아 실행하는 구조였습니다. 하지만 **실행 시점에 원격에서 받은 코드를 실행하는 방식은 Obsidian 커뮤니티 플러그인 심사에서 문제가 될 수 있습니다.** 해시를 고정해도 "원격 코드 실행"이라는 성격은 같습니다. 그래서 세 가지 안을 비교했습니다.

| 안 | 내려받는 것 | `main.js` 크기 | 정책 위험 |
|---|---|---|---|
| A. JS·WASM 모두 번들 (WASM은 base64 내장) | 모델 가중치만 | 수 MB~20MB 이상 증가(추정) — TTS를 안 쓰는 사람·휴대폰까지 부담 | 가장 낮음 |
| **B. JS는 번들, WASM만 고정 버전 다운로드 (채택)** | 모델 가중치 + WASM 1개 | 수백 KB 증가(추정) | WASM도 실행 코드라 회색지대 |
| C. JS·WASM 모두 다운로드 (처음 안) | 모델 가중치 + JS + WASM | 거의 그대로 | 가장 높음 |

- **B를 고른 이유**: 지금은 커뮤니티 디렉터리가 아니라 BRAT으로 배포합니다(`README.md`). `main.js` 크기를 크게 늘리지 않으면서, 동적으로 실행되는 JS는 없앱니다. WASM은 번들 JS와 같은 버전으로 고정하고 SHA-256으로 검증합니다.
- **WASM 불러오기**: 캐시 폴더의 `.wasm`을 `fs.readFile`로 읽어 `ort.env.wasm.wasmBinary`(ArrayBuffer)로 넘깁니다. URL로 불러오지 않습니다. 이 옵션이 고정할 버전에서 지원되는지는 미확인입니다.
- **번들 방식**: `onnxruntime-web`은 TTS 엔진을 처음 쓸 때만 초기화합니다. 면접에서 로컬 AI 음성을 쓰지 않는 사람에게는 메모리와 시작 속도 영향이 없게 합니다. esbuild가 `import()`를 한 파일로 합치므로 크기 증가는 피할 수 없습니다.
- **커뮤니티 디렉터리에 등록할 때**: 그때는 A안으로 바꾸거나, 이 기능을 빼고 등록할지 다시 정합니다.

### 3.5 Worker 생성 방식

Obsidian은 `main.js`·`styles.css`·`manifest.json` 세 파일만 설치하므로 별도 worker 파일을 둘 수 없습니다. worker 코드는 `main.js` 안에 문자열로 넣고 `new Worker(URL.createObjectURL(new Blob([code])))`로 띄웁니다(inline worker). `onnxruntime-web`을 worker 안에서 쓰려면 worker 문자열에도 ORT 코드가 들어가야 합니다. 이 경우 `main.js`에 ORT가 두 번 들어가지 않도록 esbuild 설정을 따로 잡아야 합니다. 대안으로 메인 스레드에서 ORT를 쓰고 `ort.env.wasm.proxy = true`(ORT 자체 프록시 worker)에 맡기는 방법도 있습니다. 어느 쪽이 Obsidian(Electron)에서 동작하는지는 미확인입니다.

---

## 4. `Supertonic 3` 한국어 추론 파이프라인 상세 (`core` & `ui`)

수퍼톤 공식 JavaScript 레퍼런스(`supertone-inc/supertonic` MIT 코드)와 같은 전처리·토크나이징 규격을 TypeScript로 구현합니다. 레퍼런스 출력과 토큰 ID가 같은지 테스트로 확인합니다.

### 4.1 1단계: 한국어 낭독 텍스트 정제 & 문장 분할 (`src/core/supertonic-model.ts`)
1. **수식·기호 발음 자연화 (`speakableMarkdown` 고도화)**:
   - 현재(`1.10.6`) `speakableMarkdown`(`src/core/interview-queue.ts`)은 모든 `$…$`·`$$…$$`를 `" 수식 "`으로 바꿉니다. 그래서 `$N$개의 표본`이 `"수식 개의 표본"`으로 읽힙니다. 이 문제를 함께 해결합니다.
   - 짧은 인라인 변수·그리스 문자·제곱(`$N$`→`N`, `$\alpha$`→`알파`, `$\mu$`→`뮤`, `$\sigma^2$`→`시그마 제곱`, `$10\%$`→`10%`)은 발음 그대로 살리고, 분수·적분·행렬(`\frac`, `\int`, `\sum`, `$$...$$`) 같은 복합 수식만 `"수식"`으로 축약합니다.
   - 단어 사이 슬래시(`비교/대조` → `비교, 대조`) 등 구두점 호흡을 정돈합니다.
2. **안전 길이 문장 분할 (`splitIntoTtsChunks`)**:
   - 질문이 여러 문장으로 길게 이어질 때(예: 180자 초과) 마침표·물음표 단위로 문장을 나누어 순차 합성한 뒤 문장 사이에 `0.18초`(`44100 * 0.18` 샘플의 `0` 패딩) 자연스러운 호흡 간격을 이어 붙입니다. 긴 서술형 질문에서 억양이 뭉개지는 것을 줄이려는 목적입니다(분할 기준 길이는 실측으로 조정).

### 4.2 2단계: G2P-Free `NFKD` 한글 자모 토크나이징
Supertonic은 별도의 무거운 한국어 형태소 분석기 없이 **유니코드 정준 분해(`NFKD`)** 후 코드포인트를 `unicode_indexer.json`에 매핑하는 방식을 씁니다.

```ts
export function encodeSupertonicText(text: string, indexer: Record<string, number>, lang = "ko"): BigInt64Array {
  // 1. 한글 음절('가')을 초성·중성·종성 자모 코드포인트로 NFKD 분해
  const normalized = text.normalize("NFKD");
  // 2. 언어 태그(<ko>...</ko>) 감싸기 규격 적용 후 코드포인트별 토큰 ID 매핑
  const tagged = `<${lang}>${normalized}</${lang}>`;
  const ids: bigint[] = [];
  for (const char of tagged) {
    const code = String(char.codePointAt(0)!);
    const tokenId = indexer[code];
    if (tokenId !== undefined) ids.push(BigInt(tokenId));
  }
  return BigInt64Array.from(ids);
}
```
*(※ 실제 구현 시 `Supertone/supertonic-3`의 `tts.json` 및 공식 `web/helper.js`의 정확한 언어 태그/마스크 텐서 shape(`text_ids`, `text_mask`)를 그대로 따릅니다.)*

### 4.3 3단계: 4개 ONNX 모델 순차 추론 & 네이티브 속도 제어 (`supertonic-engine.ts`)

```mermaid
flowchart LR
    T["정제된 한국어 문장<br/>+ NFKD 토큰 ID"] --> DP["1. duration_predictor.onnx<br/>(+ style_dp, speed 배율)"]
    T --> TE["2. text_encoder.onnx<br/>(+ style_ttl)"]
    DP --> VE["3. vector_estimator.onnx<br/>(Flow-matching 8 steps)"]
    TE --> VE
    VE --> VO["4. vocoder.onnx"]
    VO --> WAV["Float32Array (44.1kHz)<br/>→ 16-bit WAV Uint8Array"]
```

- **실행 백엔드 우선순위**:
  1. **`webgpu`** (Apple Silicon Metal / Windows DirectX 12 가속 — 문장당 약 0.08 ~ 0.18초, 추정)
  2. **`wasm`** (WebGPU 미지원 기기 폴백, SIMD 활성화 — 문장당 약 0.25 ~ 0.5초, 추정)
- **UI 블로킹 방지**:
  - 모든 ONNX 세션 로드와 `run()` 연산은 전용 **Web Worker**(또는 `ort.env.wasm.proxy = true` 워커 스레드, [3.5](#35-worker-생성-방식) 참고) 안에서 실행합니다. 추론 중에도 면접 타이머·마이크 볼륨 바·`Space` 건너뛰기 입력이 바로 반응하게 합니다.
- **네이티브 발화 속도(`speed`) 반영**:
  - 기존 면접 설정의 `읽기 속도`(`0.85` / `1` / `1.15` / `1.3`)를 `<audio>` 재생 배속이 아닌 `duration_predictor`의 `speed` 파라미터로 직접 전달하여, 빠르게 읽어도 피치가 변형되지 않게 합니다.
- **메모리 수명주기 관리 (RAM 절약)**:
  - 평소(`오늘`, `학습현황`, `문제`, 일반 카드 학습)에는 모델을 메모리에 올리지 않아 추가 메모리를 쓰지 않습니다.
  - 면접 세션을 시작하거나 `미리 듣기`를 눌렀을 때만 워커를 띄워 모델을 로드(최초 콜드 스타트 약 0.6~1.2초, 추정)하고, **면접 연습 창을 닫으면(`InterviewSession.close()`) 워커를 즉시 종료(`worker.terminate()`)해 메모리(약 300MB, 추정)를 반납**합니다.

---

## 5. 프리페치(Prefetch) & 인메모리 캐시 흐름

로컬 모델의 첫 문장 콜드 스타트(모델 로드 ~0.8초 + 합성 ~0.2초, 추정)를 마이크 권한 획득 시간 뒤에 숨기도록 아래와 같이 맞물립니다.

```mermaid
sequenceDiagram
    participant User as 사용자
    participant Modal as InterviewSetupModal
    participant Worker as Supertonic Worker + Cache
    participant Session as InterviewSession

    User->>Modal: 「면접 시작」 클릭
    par 마이크 권한 획득과 모델 워밍업·1번 질문 합성 동시 진행
        Modal->>Modal: recorder.acquire()
    and
        Modal->>Worker: init() + prefetch(1번 질문)
        Worker-->>Worker: 44.1kHz WAV 생성 → 메모리 캐시 저장
    end
    Modal->>Session: 세션 오픈 & presentQuestion(1번)
    Session->>Worker: speak(1번 질문)
    Note over Session,Worker: 이미 합성 완료(또는 직전) → 바로 낭독 시작
    Session->>Worker: prefetch(2번 질문 + 1순위 연계 질문)
    Worker-->>Worker: 사용자가 듣고 답하는 동안 2번 질문 미리 합성 완료
    Session-->>Session: 1번 낭독 종료 → 200ms 뒤 마이크 녹음 시작
    User->>Session: 답변 완료 후 Enter (다음 질문)
    Session->>Worker: speak(2번 질문)
    Note over Session,Worker: 미리 합성돼 있으면 캐시 적중 → 바로 재생 (답변이 아주 짧으면 합성 대기 가능)
```

1. **인메모리 LRU 캐시 (최대 40문항)**:
   - `L`(질문 다시 듣기)을 누르거나, 리뷰 후 **`체크한 N문제 다시 연습`(2차 턴)**으로 들어갈 때 이미 합성된 WAV 바이트를 캐시에서 꺼내 연산 0회로 즉시 재생합니다(2차 턴 전환 시에는 워커와 캐시를 유지했다가 최종 종료 시 함께 해제).
2. **중단·건너뛰기(`Space`) 즉시성**:
   - 낭독 중 `Space` 또는 `바로 답하기`를 누르면 재생 중인 `<audio>`를 즉시 멈추고 `Blob URL`을 `revokeObjectURL`로 정리한 뒤 바로 녹음을 시작합니다.

---

## 6. 설정 데이터 모델 및 UI 구성안

### 6.1 `InterviewPreferences` 확장 (`src/core/interview-queue.ts`)
기존 로컬 설정(`mia-study:interview:...`)에 비민감 필드 2개만 추가하며, 기존 `1.10.6` 설정과 하위 호환됩니다(새 필드가 없으면 `ttsEngine: "os"`로 읽음, `data.json` 변경 없음).

```ts
export type InterviewTtsEngine = "os" | "supertonic";
export type SupertonicVoiceId = "M1" | "M2" | "M3" | "M4" | "M5" | "F1" | "F2" | "F3" | "F4" | "F5";

export const SUPERTONIC_VOICES: ReadonlyArray<{ id: SupertonicVoiceId; label: string }> = [
  { id: "M1", label: "남성 1" },
  { id: "M2", label: "남성 2" },
  { id: "M3", label: "남성 3" },
  { id: "M4", label: "남성 4" },
  { id: "M5", label: "남성 5" },
  { id: "F1", label: "여성 1" },
  { id: "F2", label: "여성 2" },
  { id: "F3", label: "여성 3" },
  { id: "F4", label: "여성 4" },
  { id: "F5", label: "여성 5" },
];
```
목소리 특징(톤·나이대)은 공식 설명이 확인되지 않아 이름에 넣지 않습니다. 고를 때는 `미리 듣기`로 들어 보게 합니다.

### 6.2 데스크톱 면접 시작 모달(`InterviewSetupModal`) 화면 흐름

- **휴대폰·태블릿(`Platform.isMobile === true`, iPad 포함)**: 메모리 보호와 `node:*` 미지원 때문에 기존과 동일하게 `기기 기본 음성` UI만 표시합니다(개선된 수식 발음 정제는 모바일에도 그대로 적용됨).
- **데스크톱(`!Platform.isMobile`)**: `면접관 음성으로 질문 읽기`를 켜면 **`음성 방식`** 선택(`로컬 AI 음성 (Supertonic · 고품질 무료)` / `기기 기본 음성`)이 나타납니다.

#### 상태 A — 아직 로컬 AI 모델을 받지 않은 경우
```text
음성 방식              [ 로컬 AI 음성 (Supertonic · 고품질 무료) ▾ ]
로컬 AI 음성 모델      미설치 · 최초 1회 다운로드 후 오프라인에서 무제한 작동합니다.
                       (보관함 밖 캐시 폴더에 약 280MB 저장 · 동기화 용량 미사용)
                       [ 모델 내려받기 (약 280MB) ]
```
- `[모델 내려받기]`를 처음 누르면 먼저 **라이선스 확인 창**을 띄웁니다. 수퍼톤 출처, 모델 라이선스(OpenRAIL-M) 링크, 사용 제한 조항 요약을 보여 주고, `동의하고 내려받기`를 눌러야 다운로드를 시작합니다. 동의 여부는 기기 로컬 설정에만 기록합니다.
- `[모델 내려받기]` 클릭 시 모달 안에서 실시간 진행 막대(`.mia-meter` 재사용)와 상태 줄(`다운로드 중… 4 / 7 파일 · 156 / 280 MB (55%)` + `[취소]`)이 표시됩니다.
- 다운로드가 완료되면 즉시 아래 **상태 B**로 자동 전환됩니다.

#### 상태 B — 로컬 AI 모델이 설치된 경우
```text
음성 방식              [ 로컬 AI 음성 (Supertonic · 고품질 무료) ▾ ]
AI 면접관 목소리       [ 남성 1 (차분한 기본 면접관)             ▾ ] [미리 듣기]
읽기 속도              [ 보통                                    ▾ ]
로컬 AI 모델 관리      설치됨 (280MB · 오프라인 사용 가능)          [모델 삭제]
```
- 모델이 아직 설치되지 않은 상태에서 바로 `면접 시작`을 누르면 `"로컬 AI 모델이 아직 설치되지 않아 이번 면접은 기기 기본 음성으로 진행합니다."` 안내 후 중단 없이 면접을 시작합니다.

---

## 7. 예외 상황 및 안전장치 매트릭스

| 상황 | 처리 방식 |
|---|---|
| 다운로드 중 인터넷 끊김 / 창 닫기 | `.part` 임시 파일만 정리하고 이미 검증된 파일은 보존 → 다음 다운로드 시 이어받기 |
| SHA-256 해시 불일치 / 파일 손상 | 손상된 파일 즉시 삭제 후 안내 표시, 실전 중 발견 시 `기기 기본 음성`으로 자동 폴백 |
| 디스크 여유 공간 부족 (`ENOSPC`) | 쓰기 즉시 중단 · 임시 파일 삭제 후 `"저장 공간이 부족합니다"` 명확한 한국어 안내 |
| WebGPU 드라이버 오류 | 자동으로 `WASM` CPU 백엔드로 재시도 → 그마저 실패하면 세션 1회 안내 후 `기기 기본 음성` 폴백 |
| 라이선스 확인 창에서 취소 | 다운로드하지 않고 `기기 기본 음성` 유지 |
| 면접 중 플러그인 비활성화 / 창 닫기 | 진행 중 다운로드 `AbortController.abort()`, 추론 워커 즉시 `terminate()`, `Blob URL` 전량 해제 |

---

## 8. 라이선스 및 공개 저장소 준수 사항

1. **라이선스 정합성**:
   - 수퍼톤 공식 추론 샘플 코드(`supertone-inc/supertonic`): **MIT License** (본 플러그인 MIT 라이선스와 호환).
   - `onnxruntime-web`: **MIT License**.
   - `Supertonic 3` 모델 가중치(`Supertone/supertonic-3`): **BigScience Open RAIL-M License** — 본 플러그인 Git 저장소나 릴리스 ZIP에 가중치를 재배포하지 않고 사용자가 직접 공식 Hugging Face에서 내려받아 로컬 실행합니다. OpenRAIL-M에는 사용 제한 조항이 있으므로 내려받기 전 라이선스 확인 창(6.2)에서 동의를 받고, `CREDITS.md`에 수퍼톤 출처와 모델 라이선스 링크를 표기합니다.
2. **저장 형식·FSRS 불변**:
   - `data.json`, `ui-state.json`, `MIA Study Sync/`, `문제은행.md` 변경 **0건**.

---

## 9. 단계별 구현 순서 및 검증(Vitest) 계획

### 구현 순서 (4단계 분할)
1. **Step 1 (`core/supertonic-model.ts` + `interview-queue.ts`)**:
   - 에셋 매니페스트, `NFKD` 한글 자모 토크나이저, 인라인 수식 발음 정제기, 문장 분할기, `Float32Array` → 44.1kHz 16-bit WAV 인코더, `parseInterviewPreferences` 확장 구현.
2. **Step 2 (`services/supertonic-storage.ts`)**:
   - OS별 캐시 디렉터리 계산, 설치 여부 검사, 진행률·`AbortSignal` 지원 다운로더(`.part` 원자적 교체 + SHA-256 검증), 모델 전체 삭제 구현.
3. **Step 3 (`ui/supertonic-engine.ts` + `ui/interview-speaker.ts`)**:
   - Web Worker 기반 4단계 ONNX 추론기(WebGPU → WASM 폴백), 40개 LRU 캐시, `SupertonicInterviewSpeaker` + `FallbackInterviewSpeaker` 구현.
4. **Step 4 (`ui/interview-overlay.ts` + `styles.css` + 문서)**:
   - 데스크톱 면접 시작 모달 내 모델 다운로드/삭제/목소리 선택/미리 듣기 UI 연결, 실전 `prefetch` 연결, `CREDITS.md` 출처 추가 후 `npm run verify:full` 전체 검증.

### 자동화 테스트 항목
- `tests/supertonic-model.test.ts` (신규):
  - 한국어 문장(`"표본분산과 자유도를 설명하세요."`)의 `NFKD` 자모 분해 및 `unicode_indexer` 토큰 ID 변환 정확성 검증
  - 인라인 수식(`$N$`, `$\alpha$`, `$x^2$`) 자연 발음 변환 및 복합 수식 축약 검증
  - 장문 질문 문장 분할 및 무음 패딩 결합 후 44.1kHz WAV RIFF 헤더 무결성 검증
  - `parseInterviewPreferences`의 `1.10.6` 기존 데이터 하위 호환성 검증 (새 필드가 없으면 `ttsEngine: "os"`)
- `tests/supertonic-storage.test.ts` (신규):
  - 임시 디렉터리 기반 다운로드 완료 후 `manifest.json` 생성 및 `isInstalled()` 판정 검증
  - SHA-256 불일치 시 `.part` 폐기 및 실패 보고 검증
  - 일부 파일 완료 후 중단 → 재시도 시 완료된 파일 건너뛰기(이어받기) 검증
  - `removeModel()` 실행 시 캐시 폴더 깔끔히 정리되는지 검증
- `tests/interview-speaker.test.js` & `tests/interview-session.test.js` 보강:
  - `SupertonicInterviewSpeaker`의 `prefetch` 적중 시 중복 추론 미발생 검증
  - 추론 예외 발생 시 `FallbackInterviewSpeaker`가 면접 중단 없이 `speechSynthesis`로 이어 읽는지 검증
  - 세션 `close()` 시 워커 `dispose()` 및 생성된 `Blob URL` 전량 해제 검증
- 아키텍처·전체 회귀: `npm run verify:full` 통과 확인(`tests/architecture.test.ts` 포함).

---

## 10. 미확인 항목 (구현 전 확인)

1. **정책**: WASM만 내려받는 B안([3.4](#34-내려받은-코드-실행-정책-검토))이 나중에 커뮤니티 디렉터리 심사를 통과할 수 있는지
2. **ORT 연동**: 고정할 `onnxruntime-web` 버전에서 `env.wasm.wasmBinary`로 WASM을 넘기는 방식과 WebGPU(`jsep`) 백엔드가 함께 동작하는지
3. **Worker**: Obsidian(Electron)에서 Blob URL inline worker 안의 ORT와 `proxy` 방식 중 어느 쪽이 동작하는지([3.5](#35-worker-생성-방식))
4. **번들 크기**: ORT JS를 번들했을 때 `main.js`가 얼마나 커지는지 (현재 약 1.1MB)
5. **수치 실측**: 모델 총용량, 문장당 합성 시간(WebGPU/WASM), 콜드 스타트, 메모리 사용량
6. **모델 규격**: `Supertone/supertonic-3`의 실제 파일 구성·언어 태그·`text_ids`/`text_mask` shape이 이 문서(4.2, 3.2)와 같은지, 고정할 커밋 리비전
7. **음질**: OS 기본 음성과 비교해 한국어 낭독이 실제로 나은지 (사람이 직접 들어 보고 판단)
8. **라이선스**: OpenRAIL-M 사용 제한 조항을 확인 창에 어떻게 요약할지
