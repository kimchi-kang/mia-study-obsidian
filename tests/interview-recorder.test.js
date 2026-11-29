import { expect, it, vi } from "vitest";
import { InterviewRecorder } from "../src/ui/interview-recorder";

it("녹음기의 입력 레벨을 읽고 마이크와 오디오 컨텍스트를 한 번만 해제한다", async () => {
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const readSamples = vi.fn(samples => samples.fill(136));
  const analyser = { fftSize: 2048, getByteTimeDomainData: readSamples };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const close = vi.fn().mockRejectedValue(new Error("닫기 실패"));
  class TestAudioContext {
    createMediaStreamSource = vi.fn(() => source);
    createAnalyser = () => analyser;
    close = close;
  }
  const recorder = new InterviewRecorder({
    mediaDevices: { getUserMedia: async () => stream },
    MediaRecorder: class {},
    AudioContext: TestAudioContext,
  });

  await recorder.acquire();
  expect(source.connect.mock.calls).toEqual([[analyser]]);
  expect(recorder.getLevel()).toBe(0.25);
  expect(readSamples.mock.calls[0][0]).toHaveLength(1024);
  readSamples.mockImplementationOnce(() => { throw new Error("분석 실패"); });
  expect(recorder.getLevel()).toBe(0);

  track.dispatchEvent(new Event("ended"));
  recorder.dispose();
  expect(recorder.getLevel()).toBe(0);
  expect(source.disconnect).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(track.stop).toHaveBeenCalledTimes(1);
});

it("stop 이벤트가 오지 않아도 3초 뒤 모인 조각까지로 녹음을 마무리한다", async () => {
  vi.useFakeTimers();
  try {
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
    // stop()을 불러도 stop 이벤트를 보내지 않는 녹음기
    class StuckRecorder extends EventTarget {
      static isTypeSupported() { return true; }
      state = "inactive";
      mimeType = "audio/webm";
      start() {
        this.state = "recording";
        const event = new Event("dataavailable");
        event.data = new Blob(["조각"]);
        this.dispatchEvent(event);
      }
      stop() { this.state = "inactive"; }
    }
    let clock = 0;
    const recorder = new InterviewRecorder({
      mediaDevices: { getUserMedia: async () => stream },
      MediaRecorder: StuckRecorder,
      createObjectURL: () => "blob:멈춤",
      now: () => clock,
    });
    await recorder.acquire();
    recorder.start();
    clock = 4000;
    const result = recorder.stop();
    await vi.advanceTimersByTimeAsync(3000);
    const recording = await result;
    expect(recording?.url).toBe("blob:멈춤");
    expect(recording?.durationMs).toBe(4000);
    recorder.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it("일시 정지 상태로 만들어진 오디오 컨텍스트를 깨운다", async () => {
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const resume = vi.fn(async () => {});
  class SuspendedContext {
    state = "suspended";
    resume = resume;
    createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
    createAnalyser = () => ({ fftSize: 0, getByteTimeDomainData() {} });
    close = async () => {};
  }
  const recorder = new InterviewRecorder({
    mediaDevices: { getUserMedia: async () => stream },
    MediaRecorder: class {},
    AudioContext: SuspendedContext,
  });
  await recorder.acquire();
  expect(resume).toHaveBeenCalledTimes(1);
  recorder.dispose();
});

it("정상적으로 멈춘 녹음은 대기 타이머를 남기지 않는다", async () => {
  vi.useFakeTimers();
  try {
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
    class QuickRecorder extends EventTarget {
      static isTypeSupported() { return true; }
      state = "inactive";
      mimeType = "audio/webm";
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        const data = new Event("dataavailable");
        data.data = new Blob(["조각"]);
        this.dispatchEvent(data);
        this.dispatchEvent(new Event("stop"));
      }
    }
    const recorder = new InterviewRecorder({
      mediaDevices: { getUserMedia: async () => stream },
      MediaRecorder: QuickRecorder,
      createObjectURL: () => "blob:빠름",
      now: () => 0,
    });
    await recorder.acquire();
    recorder.start();
    expect((await recorder.stop())?.url).toBe("blob:빠름");
    expect(vi.getTimerCount()).toBe(0);
    recorder.dispose();
  } finally {
    vi.useRealTimers();
  }
});
