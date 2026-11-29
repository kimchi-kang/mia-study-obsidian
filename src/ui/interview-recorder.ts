export interface InterviewRecording {
  blob: Blob;
  url: string;
  mimeType: string;
  durationMs: number;
}

export type InterviewMicErrorKind = "denied" | "not-found" | "unsupported" | "other";

export class InterviewMicError extends Error {
  constructor(readonly kind: InterviewMicErrorKind, options?: ErrorOptions) {
    super(kind, options);
    this.name = "InterviewMicError";
  }
}

/** stop 이벤트를 기다리는 최대 시간(ms). */
const STOP_TIMEOUT_MS = 3000;

export const INTERVIEW_MIME_CANDIDATES: readonly string[] = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

export function pickInterviewMimeType(isTypeSupported?: (type: string) => boolean): string {
  return INTERVIEW_MIME_CANDIDATES.find(type => isTypeSupported?.(type)) ?? "";
}

export interface InterviewRecorderEnv {
  mediaDevices?: { getUserMedia(constraints: { audio: boolean }): Promise<MediaStream> };
  MediaRecorder?: {
    new (stream: MediaStream, options?: { mimeType?: string }): MediaRecorder;
    isTypeSupported?(type: string): boolean;
  };
  AudioContext?: new () => AudioContext;
  createObjectURL?: (blob: Blob) => string;
  now?: () => number;
}

export function isInterviewRecordingSupported(env?: InterviewRecorderEnv): boolean {
  const devices = env?.mediaDevices ?? globalThis.navigator?.mediaDevices;
  return typeof devices?.getUserMedia === "function"
    && typeof (env?.MediaRecorder ?? globalThis.MediaRecorder) === "function";
}

function micErrorKind(error: unknown): InterviewMicErrorKind {
  const name = error && typeof error === "object" && "name" in error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "not-found";
  return "other";
}

interface RecordingTake {
  recorder: MediaRecorder;
  result: Promise<InterviewRecording | null>;
  requestStop(keep: boolean): void;
  cancel(): void;
}

export class InterviewRecorder {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private audioSource: MediaStreamAudioSourceNode | null = null;
  private levelMeter: { analyser: AnalyserNode; samples: Uint8Array<ArrayBuffer> } | null = null;
  private acquiring: Promise<void> | null = null;
  private streamGeneration = 0;
  private take: RecordingTake | null = null;
  private disposed = false;

  constructor(private readonly env?: InterviewRecorderEnv, private readonly onError?: (error: unknown) => void) {}

  get isRecording(): boolean {
    return this.take?.recorder.state === "recording";
  }

  async acquire(): Promise<void> {
    if (this.disposed || this.stream) return;
    if (this.acquiring) return this.acquiring;
    if (!isInterviewRecordingSupported(this.env)) throw new InterviewMicError("unsupported");
    const devices = this.env?.mediaDevices ?? globalThis.navigator.mediaDevices;
    const generation = this.streamGeneration;
    const acquiring = this.acquireStream(devices, generation);
    this.acquiring = acquiring;
    try {
      await acquiring;
    } finally {
      if (this.acquiring === acquiring) this.acquiring = null;
    }
  }

  private async acquireStream(devices: NonNullable<InterviewRecorderEnv["mediaDevices"]>, generation: number): Promise<void> {
    let stream: MediaStream;
    try {
      stream = await devices.getUserMedia({ audio: true });
    } catch (error) {
      throw new InterviewMicError(micErrorKind(error), { cause: error });
    }
    if (generation !== this.streamGeneration) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.stream = stream;
    this.connectLevelMeter(stream);
    for (const track of stream.getAudioTracks()) track.addEventListener("ended", this.onTrackEnded);
  }

  private connectLevelMeter(stream: MediaStream): void {
    const audioGlobals: typeof globalThis & { webkitAudioContext?: new () => AudioContext } = globalThis;
    const Context = this.env?.AudioContext ?? audioGlobals.AudioContext ?? audioGlobals.webkitAudioContext;
    if (!Context) return;
    try {
      const context = this.audioContext = new Context();
      const source = this.audioSource = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      this.levelMeter = { analyser, samples: new Uint8Array(analyser.fftSize) };
      // 마이크 권한을 기다린 뒤 만들어 '일시 정지' 상태로 시작하는 환경이 있어 레벨 막대가 멈추지 않게 깨운다.
      if (context.state === "suspended") void context.resume().catch(() => undefined);
    } catch {
      this.releaseLevelMeter();
    }
  }

  getLevel(): number {
    if (!this.stream || !this.levelMeter) return 0;
    const { analyser, samples } = this.levelMeter;
    try {
      analyser.getByteTimeDomainData(samples);
      let sumSquares = 0;
      for (const sample of samples) {
        const normalized = (sample - 128) / 128;
        sumSquares += normalized * normalized;
      }
      return Math.min(1, Math.sqrt(sumSquares / samples.length) * 4);
    } catch {
      return 0;
    }
  }

  private releaseLevelMeter(): void {
    const source = this.audioSource;
    const context = this.audioContext;
    this.levelMeter = null;
    this.audioSource = null;
    this.audioContext = null;
    try { source?.disconnect(); } catch { /* 연결 해제에 실패해도 컨텍스트를 닫는다. */ }
    try { void context?.close().catch(() => {}); } catch { /* 마이크 트랙 정리는 계속한다. */ }
  }

  private readonly onTrackEnded = (): void => {
    this.releaseStream();
    this.onError?.(new InterviewMicError("not-found"));
  };

  private now(): number {
    return this.env?.now?.() ?? globalThis.performance?.now() ?? Date.now();
  }

  start(): void {
    if (this.disposed || !this.stream) return;
    this.take?.cancel();
    const Recorder = this.env?.MediaRecorder ?? globalThis.MediaRecorder;
    try {
      const mimeType = pickInterviewMimeType(Recorder.isTypeSupported?.bind(Recorder));
      const recorder = new Recorder(this.stream, mimeType ? { mimeType } : undefined);
      this.take = this.createTake(recorder, mimeType);
      recorder.start(1000);
    } catch (error) {
      this.take?.cancel();
      this.onError?.(error);
    }
  }

  private createTake(recorder: MediaRecorder, mimeType: string): RecordingTake {
    const startedAt = this.now();
    const chunks: Blob[] = [];
    let stoppedAt: number | undefined;
    let keep = false;
    let settled = false;
    let stopTimeout: ReturnType<typeof setTimeout> | null = null;
    let resolve!: (recording: InterviewRecording | null) => void;
    const result = new Promise<InterviewRecording | null>(done => { resolve = done; });

    const onData = ({ data }: BlobEvent) => {
      if (data.size > 0) chunks.push(data);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      // 정상적으로 끝나면 대기 타이머를 남기지 않는다.
      if (stopTimeout !== null) clearTimeout(stopTimeout);
      stopTimeout = null;
      recorder.removeEventListener("dataavailable", onData);
      recorder.removeEventListener("stop", finish);
      recorder.removeEventListener("error", onError);
      if (this.take === take) this.take = null;
      let recording: InterviewRecording | null = null;
      try {
        if (keep && chunks.length) {
          const type = recorder.mimeType || mimeType || "audio/webm";
          const blob = new Blob(chunks, { type });
          const createURL = this.env?.createObjectURL ?? globalThis.URL.createObjectURL.bind(globalThis.URL);
          recording = { blob, url: createURL(blob), mimeType: type, durationMs: (stoppedAt ?? this.now()) - startedAt };
        }
      } catch (error) {
        this.onError?.(error);
      } finally {
        chunks.length = 0;
        resolve(recording);
      }
    };
    const onError = (error: Event) => {
      cancel();
      this.onError?.(error);
    };
    const stopRecorder = () => {
      try {
        recorder.stop();
      } catch (error) {
        keep = false;
        finish();
        this.onError?.(error);
      }
    };
    const cancel = () => {
      keep = false;
      finish();
      if (recorder.state !== "inactive") stopRecorder();
    };
    const take: RecordingTake = {
      recorder,
      result,
      requestStop: save => {
        if (stoppedAt !== undefined) {
          if (!save) keep = false;
          return;
        }
        keep = save;
        stoppedAt = this.now();
        if (recorder.state === "inactive") finish();
        else {
          stopRecorder();
          // 장치 변경 등으로 stop 이벤트가 오지 않아도 면접이 멈추지 않도록, 일정 시간 뒤 모인 조각까지로 마무리한다.
          if (!settled) stopTimeout = setTimeout(() => { if (!settled) finish(); }, STOP_TIMEOUT_MS);
        }
      },
      cancel,
    };

    recorder.addEventListener("dataavailable", onData);
    recorder.addEventListener("stop", finish);
    recorder.addEventListener("error", onError);
    return take;
  }

  async stop(): Promise<InterviewRecording | null> {
    const take = this.take;
    if (!take) return null;
    take.requestStop(true);
    return take.result;
  }

  async discard(): Promise<void> {
    const take = this.take;
    if (!take) return;
    take.requestStop(false);
    await take.result;
  }

  releaseStream(): void {
    this.streamGeneration++;
    this.acquiring = null;
    this.take?.cancel();
    const stream = this.stream;
    this.stream = null;
    this.releaseLevelMeter();
    if (!stream) return;
    for (const track of stream.getAudioTracks()) track.removeEventListener("ended", this.onTrackEnded);
    for (const track of stream.getTracks()) track.stop();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseStream();
  }
}
