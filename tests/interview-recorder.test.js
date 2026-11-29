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
