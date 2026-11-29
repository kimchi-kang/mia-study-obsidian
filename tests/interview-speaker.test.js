import { expect, it, vi } from "vitest";
import { InterviewSpeaker, isInterviewSpeechSupported } from "../src/ui/interview-speaker";

function fakeSpeech() {
  const voices = [{ lang: "en-US", name: "영어" }, { lang: "ko-KR", name: "한국어" }];
  const synthesis = { speak: vi.fn(), cancel: vi.fn(), getVoices: () => voices };
  const env = {
    speechSynthesis: synthesis,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
  };
  return { synthesis, env, speaker: new InterviewSpeaker(env) };
}

it("한국어 음성을 골라 읽고 다음 발화가 이전 발화를 취소한다", async () => {
  const { synthesis, env, speaker } = fakeSpeech();
  expect(isInterviewSpeechSupported(env)).toBe(true);
  const first = speaker.speak("첫 질문");
  const oldEnd = synthesis.speak.mock.calls[0][0].onend;
  const second = speaker.speak("두 번째 질문");
  await first;
  oldEnd();
  expect(speaker.speaking).toBe(true);
  expect(synthesis.cancel).toHaveBeenCalledOnce();
  const utterance = synthesis.speak.mock.calls[1][0];
  expect(utterance).toMatchObject({ text: "두 번째 질문", lang: "ko-KR", rate: 1, voice: { lang: "ko-KR" } });
  utterance.onend();
  await second;
  expect(speaker.speaking).toBe(false);
});

it("끝 이벤트가 없으면 타임아웃으로 발화를 중단하고 해제 뒤에는 새로 읽지 않는다", async () => {
  vi.useFakeTimers();
  try {
    const { synthesis, speaker } = fakeSpeech();
    const reading = speaker.speak("질문");
    await vi.advanceTimersByTimeAsync(4000);
    await reading;
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    speaker.dispose();
    await speaker.speak("다른 질문");
    expect(synthesis.speak).toHaveBeenCalledOnce();
    await new InterviewSpeaker({}).speak("질문");
  } finally {
    vi.useRealTimers();
  }
});

it("프리미엄·고품질·유나 음성을 먼저 고르고 재미용 음성은 뒤로 미룬다", async () => {
  const { rankKoreanVoices, pickKoreanVoice } = await import("../src/ui/interview-speaker");
  const voices = [
    { lang: "ko-KR", name: "Eddy (한국어(한국))", voiceURI: "com.apple.eloquence.ko-KR.Eddy" },
    { lang: "ko-KR", name: "Grandma (한국어(한국))", voiceURI: "com.apple.eloquence.ko-KR.Grandma" },
    { lang: "en-US", name: "Samantha" },
    { lang: "ko-KR", name: "Yuna", voiceURI: "com.apple.voice.compact.ko-KR.Yuna" },
    { lang: "ko_KR", name: "Yuna (프리미엄)", voiceURI: "com.apple.voice.premium.ko-KR.Yuna" },
    { lang: "ko-KR", name: "유나 (고품질)", voiceURI: "com.apple.voice.enhanced.ko-KR.Yuna" },
  ];
  expect(rankKoreanVoices(voices).map(v => v.voiceURI)).toEqual([
    "com.apple.voice.premium.ko-KR.Yuna", "com.apple.voice.enhanced.ko-KR.Yuna", "com.apple.voice.compact.ko-KR.Yuna",
    "com.apple.eloquence.ko-KR.Eddy", "com.apple.eloquence.ko-KR.Grandma",
  ]);
  expect(pickKoreanVoice(voices)?.voiceURI).toBe("com.apple.voice.premium.ko-KR.Yuna");
  expect(pickKoreanVoice(voices, "com.apple.eloquence.ko-KR.Eddy")?.name).toBe("Eddy (한국어(한국))");
  expect(pickKoreanVoice(voices, "없는 음성")?.voiceURI).toBe("com.apple.voice.premium.ko-KR.Yuna");
  expect(pickKoreanVoice([{ lang: "en-US", name: "Samantha" }])).toBeNull();
});

it("지정한 음성과 읽기 속도로 읽고, 느린 속도는 안전 시간을 늘린다", async () => {
  const { InterviewSpeaker } = await import("../src/ui/interview-speaker");
  const spoken = [];
  const delays = [];
  const env = {
    speechSynthesis: { speak: u => spoken.push(u), cancel() {}, getVoices: () => [
      { lang: "ko-KR", name: "Yuna (프리미엄)", voiceURI: "premium" }, { lang: "ko-KR", name: "Sandy", voiceURI: "sandy" },
    ] },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    setTimeout: (_fn, ms) => { delays.push(ms); return 0; },
    clearTimeout() {},
  };
  const speaker = new InterviewSpeaker(env, { voiceURI: "sandy", rate: 0.9 });
  void speaker.speak("질문");
  expect(spoken[0].voice.voiceURI).toBe("sandy");
  expect(spoken[0].rate).toBe(0.9);
  expect(delays[0]).toBe(Math.round(4000 / 0.9));
  speaker.dispose();
  const auto = new InterviewSpeaker(env, { rate: 5 });
  void auto.speak("질문");
  expect(spoken[1].voice.voiceURI).toBe("premium");
  expect(spoken[1].rate).toBe(1);
  auto.dispose();
});
