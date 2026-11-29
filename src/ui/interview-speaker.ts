export interface InterviewVoiceLike {
  lang: string;
  name: string;
  default?: boolean;
  voiceURI?: string;
  localService?: boolean;
}

export interface InterviewSpeakerOptions {
  /** 고정할 음성의 voiceURI 또는 이름. 없거나 찾지 못하면 자동 선택. */
  voiceURI?: string;
  /** 읽기 속도 (0.5~2). */
  rate?: number;
}

export interface InterviewUtteranceLike {
  text: string;
  lang: string;
  voice: InterviewVoiceLike | null;
  rate: number;
  onend: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
}

export interface InterviewSpeakerEnv {
  speechSynthesis?: {
    speak(u: InterviewUtteranceLike): void;
    cancel(): void;
    getVoices(): InterviewVoiceLike[];
  };
  SpeechSynthesisUtterance?: new (text: string) => InterviewUtteranceLike;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
}

// 브라우저 음성과 발화 객체는 같은 합성기에서 가져온다.
function browserEnvironment(): InterviewSpeakerEnv {
  return globalThis as typeof globalThis & InterviewSpeakerEnv;
}

export function isInterviewSpeechSupported(env?: InterviewSpeakerEnv): boolean {
  const synthesis = env?.speechSynthesis ?? browserEnvironment().speechSynthesis;
  const Utterance = env?.SpeechSynthesisUtterance ?? browserEnvironment().SpeechSynthesisUtterance;
  return typeof synthesis?.speak === "function" && typeof Utterance === "function";
}

const PREMIUM_VOICE = /premium|프리미엄/i;
const ENHANCED_VOICE = /enhanced|고품질|향상/i;
// macOS의 재미용·옛 합성 음성(로봇 같은 소리)은 자동 선택에서 뒤로 미룬다.
const NOVELTY_VOICE = /^(?:eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|albert|bad news|bahh|bells|boing|bubbles|cellos|fred|good news|jester|junior|kathy|organ|ralph|superstar|trinoids|whisper|wobble|zarvox)\b/i;

function voiceScore(voice: InterviewVoiceLike): number {
  const label = `${voice.name} ${voice.voiceURI ?? ""}`;
  let score = 0;
  if (PREMIUM_VOICE.test(label)) score += 30;
  else if (ENHANCED_VOICE.test(label)) score += 20;
  // 한글에는 \b가 동작하지 않으므로 뒤에 공백·괄호·끝이 오는지로 판별한다.
  if (/^(?:yuna|유나)(?=$|[\s(])/i.test(voice.name)) score += 5;
  if (NOVELTY_VOICE.test(voice.name)) score -= 20;
  return score;
}

/** 한국어 음성을 자연스러운 순서(프리미엄 → 고품질 → 유나 → 기타, 재미용 음성은 맨 뒤)로 정렬한다. 같은 점수는 원래 순서 유지. */
export function rankKoreanVoices(voices: readonly InterviewVoiceLike[]): InterviewVoiceLike[] {
  return voices
    .map((voice, index) => ({ voice, index, score: voiceScore(voice) }))
    .filter(({ voice }) => voice.lang.toLowerCase().replace("_", "-").startsWith("ko"))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ voice }) => voice);
}

/** 지정한 음성(voiceURI 또는 이름)이 있으면 그것을, 없으면 가장 자연스러운 한국어 음성을 고른다. */
export function pickKoreanVoice(voices: readonly InterviewVoiceLike[], preferred = ""): InterviewVoiceLike | null {
  if (preferred) {
    const chosen = voices.find(voice => (voice.voiceURI ?? voice.name) === preferred || voice.name === preferred);
    if (chosen) return chosen;
  }
  return rankKoreanVoices(voices)[0] ?? null;
}

/** 이 기기의 한국어 음성 목록(정렬됨). 지원하지 않거나 아직 목록을 못 받았으면 빈 배열. */
export function listKoreanVoices(env?: InterviewSpeakerEnv): InterviewVoiceLike[] {
  try {
    const synthesis = env?.speechSynthesis ?? browserEnvironment().speechSynthesis;
    return synthesis ? rankKoreanVoices(synthesis.getVoices()) : [];
  } catch {
    return [];
  }
}

export function speechTimeoutMs(text: string): number {
  return Math.max(4000, text.length * 260);
}

export class InterviewSpeaker {
  private finish: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly env = browserEnvironment(), private readonly options: InterviewSpeakerOptions = {}) {}

  get speaking(): boolean { return this.finish !== null; }

  async speak(text: string): Promise<void> {
    if (this.disposed || !text.trim() || !isInterviewSpeechSupported(this.env)) return;
    this.cancel();
    const synthesis = this.env.speechSynthesis ?? browserEnvironment().speechSynthesis;
    const Utterance = this.env.SpeechSynthesisUtterance ?? browserEnvironment().SpeechSynthesisUtterance;
    if (!synthesis || !Utterance) return;
    await new Promise<void>(resolve => {
      let timer: { id: unknown } | null = null;
      let utterance: InterviewUtteranceLike | null = null;
      const finish = () => {
        if (this.finish !== finish) return;
        this.finish = null;
        try {
          if (timer) {
            if (this.env.clearTimeout) this.env.clearTimeout(timer.id);
            else clearTimeout(timer.id as ReturnType<typeof setTimeout>);
          }
          if (utterance) utterance.onend = utterance.onerror = null;
        } catch {
          // 정리에 실패해도 이 발화가 다음 발화에 영향을 주지 않는다.
        } finally {
          resolve();
        }
      };
      this.finish = finish;
      try {
        utterance = new Utterance(text);
        utterance.lang = "ko-KR";
        const rate = this.options.rate;
        utterance.rate = typeof rate === "number" && rate >= 0.5 && rate <= 2 ? rate : 1;
        utterance.voice = pickKoreanVoice(synthesis.getVoices(), this.options.voiceURI ?? "");
        utterance.onend = utterance.onerror = finish;
        const timeout = () => {
          if (this.finish === finish) this.cancel();
        };
        // 느리게 읽을수록 오래 걸리므로 안전 시간도 늘린다.
        const delay = Math.round(speechTimeoutMs(text) / Math.min(1, utterance.rate));
        timer = { id: this.env.setTimeout ? this.env.setTimeout(timeout, delay) : setTimeout(timeout, delay) };
        if (this.finish === finish) synthesis.speak(utterance);
      } catch {
        finish();
      }
    });
  }

  cancel(): void {
    const finish = this.finish;
    if (!finish) return;
    try {
      (this.env.speechSynthesis ?? browserEnvironment().speechSynthesis)?.cancel();
    } catch {
      // 합성기가 중단 이벤트를 보내지 않아도 대기를 끝낸다.
    } finally {
      finish();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }
}
