import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const usage = `사용법: node scripts/capture-mobile-screens.mjs [옵션]
  --help                 사용법 출력
  --device <phone|tablet> 캡처 기기 (기본 phone)
  --print-config         해석한 설정을 JSON으로 출력
  --list-screens         지원 화면을 캡처 순서대로 출력
  --screens <a,b,...>    지정한 화면만 캡처 (기본 전체)
  --out <dir>            저장 폴더 (phone 기본 artifacts/mobile-screens/<YYYYMMDD-HHMMSS>,
                         tablet 기본 artifacts/tablet-screens/<YYYYMMDD-HHMMSS>)
  --sizes <WxH,...>      화면 크기 (phone 기본 375x812,390x844, tablet 기본 768x1024,820x1180,1180x820)
  --scale <n>            확대 배율 (1~3 정수, 기본 2)
  --obsidian <path>      Obsidian 실행 파일 (기본 /Applications/Obsidian.app/Contents/MacOS/Obsidian)
  --port <n>             CDP 포트 (기본 9333)
  --keep                 임시 폴더 보존
  --prepare-only <dir>   격리 환경만 준비하고 경로를 JSON으로 출력`;

function defaultOutput(device) {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(pad).join("");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join("");
  const folder = device === "tablet" ? "tablet-screens" : "mobile-screens";
  return join("artifacts", folder, `${date}-${time}`);
}

function parseArgs(args) {
  const options = {
    device: "phone",
    scale: "2",
    obsidian: "/Applications/Obsidian.app/Contents/MacOS/Obsidian",
    port: "9333",
  };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (["--help", "--keep", "--list-screens", "--print-config"].includes(flag)) {
      options[flag.slice(2)] = true;
      continue;
    }
    if (!["--out", "--sizes", "--scale", "--obsidian", "--port", "--prepare-only", "--screens", "--device"].includes(flag)) {
      throw new Error(`알 수 없는 옵션: ${flag}`);
    }
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`${flag}에 값을 입력하세요.`);
    if (flag === "--device" && value !== "phone" && value !== "tablet") {
      throw new Error("--device는 phone 또는 tablet이어야 합니다.");
    }
    options[flag.slice(2)] = value;
  }

  const selected = options.screens?.split(",").map((name) => name.trim()) ?? screens;
  const unknown = selected.filter((name) => !screens.includes(name));
  if (unknown.length) throw new Error(`알 수 없는 화면: ${unknown.map((name) => JSON.stringify(name)).join(", ")}`);
  const defaultSizes = options.device === "tablet" ? "768x1024,820x1180,1180x820" : "375x812,390x844";
  const sizes = (options.sizes ?? defaultSizes).split(",");
  if (options.device === "tablet") {
    const tooSmall = sizes.find((size) => (
      /^\d+x\d+$/.test(size) && Math.min(...size.split("x").map(Number)) < 600
    ));
    if (tooSmall) throw new Error(`태블릿 크기는 짧은 변이 600 이상이어야 합니다: ${tooSmall}`);
  }
  // 너비·높이가 0이면 기기 흉내가 무의미하므로 1 이상 숫자만 받는다.
  if (sizes.some((size) => !/^[1-9]\d{2,3}x[1-9]\d{2,3}$/.test(size))) {
    throw new Error("--sizes는 375x812,390x844처럼 입력하세요.");
  }
  // 같은 크기를 두 번 쓰면 같은 PNG를 덮어쓰면서 기록만 두 배가 되므로 거부한다.
  if (new Set(sizes).size !== sizes.length) throw new Error("--sizes에 같은 크기가 중복되었습니다.");
  if (!/^[1-3]$/.test(options.scale)) throw new Error("--scale은 1~3 정수여야 합니다.");
  const port = Number(options.port);
  if (!/^\d+$/.test(options.port) || port < 1 || port > 65535) {
    throw new Error("--port는 1~65535 정수여야 합니다.");
  }
  const out = resolve(options.out ?? defaultOutput(options.device));
  // 저장소 루트에 쓰면 플러그인 manifest.json을 캡처 기록으로 덮어쓰므로 막는다.
  if (out === repo) throw new Error("--out에 저장소 루트를 쓸 수 없습니다. 하위 폴더를 지정하세요.");
  return {
    ...options,
    screens: screens.filter((name) => selected.includes(name)),
    sizes,
    out,
    scale: Number(options.scale),
    port,
  };
}

const examples = "모바일 캡처 예시";
const keywordFolder = `${examples}/키워드`;
const subjects = [
  {
    name: "지리학 기초",
    keyword: "지도 축척",
    cards: [
      ["지도 축척", "지도 축척은 무엇을 나타내나요?", "지도에서 잰 거리와 실제 거리의 비율을 나타냅니다."],
      ["등고선", "등고선은 어떤 점을 이은 선인가요?", "해발 높이가 같은 지점들을 이은 선입니다."],
      ["위도", "위도를 재는 기준선은 무엇인가요?", "위도는 적도를 0도로 하여 남쪽과 북쪽으로 잽니다."],
      ["경도", "경도를 재는 기준선은 무엇인가요?", "본초 자오선을 0도로 하여 동쪽과 서쪽으로 잽니다."],
      ["삼각주", "하구에서 삼각주는 어떻게 만들어지나요?", "강물이 운반하던 모래와 진흙이 유속이 느려지는 하구에 쌓이면서 형성됩니다."],
      ["분수계", "분수계는 무엇을 나누나요?", "빗물이 서로 다른 하천으로 흘러가는 유역의 경계를 나눕니다."],
      ["평야", "평야는 어떤 지형인가요?", "높이 변화가 작고 넓게 펼쳐진 평탄한 지형입니다."],
      ["반도", "반도는 어떤 모양의 땅인가요?", "한쪽이 육지와 이어지고 나머지 방향이 물로 둘러싸인 땅입니다."],
      ["조석", "조석이란 무엇인가요?", "달과 태양의 인력 등의 영향으로 해수면 높이가 주기적으로 달라지는 현상입니다."],
      ["계절풍", "계절풍의 방향은 어떻게 달라지나요?", "계절에 따라 육지와 바다의 가열 정도가 달라져 주된 바람 방향이 바뀝니다."],
      ["풍화", "풍화와 침식은 어떻게 다른가요?", "풍화는 암석을 제자리에서 잘게 부수거나 성분을 바꿉니다. 침식은 물이나 바람 등이 물질을 깎아 옮기는 과정입니다.", null, "비교형"],
      ["지도 축척이 서로 다른 두 장의 지도에서 같은 구간을 재었을 때 실제 거리를 비교하는 방법", "축척이 1:25,000인 지도와 1:50,000인 지도에서 각각 4cm로 표시된 두 산책로의 실제 거리는 얼마인가요?", "첫 번째 지도에서는 1cm가 실제 250m에 해당하므로 4cm는 1km입니다. 두 번째 지도에서는 1cm가 500m에 해당하므로 같은 4cm가 실제 2km입니다.\n\n두 지도 위에서 각각 같은 길이로 보이는 선이라도, 지도마다 축척을 적용하고 단위를 맞춘 뒤 실제 거리를 비교해야 합니다.", "지도 축척", "계산형"],
    ],
  },
  {
    name: "통계이론 입문",
    keyword: "중앙값",
    cards: [
      ["중앙값", "중앙값은 무엇인가요?", "자료를 크기순으로 정렬했을 때 가운데에 있는 값입니다. 관측값이 짝수 개면 가운데 두 값의 평균을 사용합니다."],
      ["산술평균", "산술평균을 어떻게 구하나요?", "관측값의 합을 관측값의 개수로 나눕니다."],
      ["최빈값", "최빈값은 어떤 값인가요?", "자료에서 가장 자주 나타난 값입니다."],
      ["범위", "관측값의 범위는 어떻게 계산하나요?", "최댓값에서 최솟값을 뺍니다."],
      ["표본", "표본이란 무엇인가요?", "조사하려는 모집단에서 실제로 관찰하거나 뽑은 일부입니다."],
      ["표준편차", "표준편차는 분산과 어떤 관계인가요?", "표준편차는 분산의 음이 아닌 제곱근입니다."],
      ["사분위 범위", "사분위 범위는 무엇을 나타내나요?", "제3사분위수에서 제1사분위수를 뺀 값으로, 자료 가운데 절반의 퍼짐을 나타냅니다."],
      ["상대도수", "상대도수는 어떻게 구하나요?", "해당 범주의 도수를 전체 도수의 합으로 나눕니다."],
      ["산점도", "산점도는 언제 쓰나요?", "짝을 이룬 두 수치 변수의 분포와 관계를 살펴볼 때 씁니다."],
      ["독립 사건", "어떤 두 사건을 독립이라고 하나요?", "두 사건이 동시에 일어날 확률이 각 사건의 확률을 곱한 값과 같을 때 독립이라고 합니다."],
      ["보완 사건", "어떤 사건의 확률이 0.3이면 그 여사건의 확률은 얼마인가요?", "1 - 0.3 = 0.7입니다.", null, "계산형"],
      ["평균과 중앙값을 함께 사용해 새 관측값이 대표값에 주는 영향을 설명하는 방법", "2, 3, 4, 5, 6에서 마지막 값이 60으로 바뀌면 두 대표값은 어떻게 달라지나요?", "바뀌기 전의 평균은 4이고 바뀐 뒤의 평균은 14.8입니다. 두 경우 모두 정렬했을 때 세 번째 값이 4이므로 중앙값은 그대로 4입니다.\n\n전체 합에 의존하는 평균은 극단값이 바뀔 때 크게 움직일 수 있습니다. 가운데 순서에 의존하는 중앙값은 그 순서가 유지되는 동안 그대로입니다. 두 값을 함께 보면 자료를 다른 방식으로 요약할 수 있습니다.", "중앙값", "계산형"],
    ],
  },
  {
    name: "가정식 레시피",
    keyword: "잔열",
    cards: [
      ["잔열", "가열을 멈춘 뒤에도 조리가 이어지는 이유는 무엇인가요?", "재료와 조리 도구에 남은 열이 재료 안으로 전달되기 때문입니다."],
      ["채소 데치기", "초록 채소를 데친 뒤 찬물에 넣는 이유는 무엇인가요?", "빠르게 식혀 남은 열로 채소가 더 익는 것을 줄입니다."],
      ["면 삶기", "삶는 동안 면을 저어 주는 이유는 무엇인가요?", "면끼리 붙거나 바닥에 달라붙는 것을 줄이기 위해서입니다."],
      ["드레싱", "기름과 식초 드레싱을 먹기 직전에 저어 주는 이유는 무엇인가요?", "분리된 기름을 작은 방울로 분산시켜 재료에 골고루 묻히기 위해서입니다."],
      ["버섯 굽기", "팬 하나에 버섯을 너무 많이 넣으면 어떤 일이 생기나요?", "수분이 빠르게 증발하지 못해 버섯이 노릇하게 굽히기보다 찌듯이 익습니다."],
      ["밥 뜸 들이기", "밥을 지은 뒤 뚜껑을 덮고 잠시 두는 이유는 무엇인가요?", "남은 열과 수분이 고르게 퍼지는 데 도움이 됩니다.", "잔열", "원리형"],
      ["양파 볶기", "양파를 볶다가 너무 빨리 갈색이 되면 어떻게 하나요?", "불을 낮추고 섞어 주며 필요하면 물을 조금 넣어 팬의 온도를 낮춥니다."],
      ["감자 으깨기", "익힌 감자를 오래 세게 섞으면 질감은 어떻게 되나요?", "전분이 많이 빠져나와 끈적한 질감이 될 수 있습니다."],
      ["과일 갈변", "잘라 둔 사과 표면에 레몬즙을 바르는 이유는 무엇인가요?", "레몬즙의 산성 성분 등이 사과의 갈변을 늦추는 데 도움이 됩니다."],
      ["소스 농도", "묽은 토마토소스는 어떻게 걸쭉하게 만들 수 있나요?", "뚜껑을 열고 약하게 끓여 물을 증발시키면 됩니다."],
      ["계량 단위", "1큰술을 15mL로 잡으면 3큰술은 몇 mL인가요?", "15mL에 3을 곱한 45mL입니다.", null, "계산형"],
      ["달걀을 부드럽게 익힐 때 불을 끄는 시점과 그릇에 옮기는 시점을 함께 정하는 방법", "스크램블드에그가 뜨거운 팬 위에서 지나치게 단단해지지 않게 하려면 어떻게 하나요?", "약한 불에서 주걱으로 천천히 저어 덩어리를 만들고 달걀이 원하는 정도에 가까워지면 불에서 내립니다. 팬을 불에서 내려도 팬에 남은 열이 계속 달걀에 전달됩니다.\n\n뜨거운 팬 위에 두는 시간이 길수록 더 단단해지므로 원하는 상태가 되면 바로 그릇에 옮깁니다. 사용하는 팬의 두께와 한 번에 조리하는 양에 맞춰 불에서 내리는 시점을 조절합니다.", "잔열", "응용형"],
    ],
  },
];

function writeJson(path, data) {
  return fs.writeFile(path, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
}

async function writeExamples(vault) {
  const timestamp = new Date().toISOString();
  await fs.mkdir(join(vault, keywordFolder), { recursive: true });
  for (const { name, keyword, cards } of subjects) {
    const subject = join(vault, examples, name);
    await fs.mkdir(subject);
    const blocks = cards.map(([title, question, answer, linkedKeyword, type = "정의형"]) => {
      const link = linkedKeyword ?? (title === keyword ? keyword : "");
      return [
        `### ${title}`, "", "> [!question] 문제", `> ${question}`, `^mia-q-${randomUUID()}`, "",
        "> [!mia]- 학습 정보", `> 유형: ${type}`,
        link ? `> 핵심: [[${keywordFolder}/${link}|${link}]]` : "> 핵심:",
        "> 보조:", `> 생성: ${timestamp}`, `> 수정: ${timestamp}`, "", "#### 정답", "", answer,
      ].join("\n");
    });
    await fs.writeFile(join(subject, "문제은행.md"), [`# ${name} 문제은행`, ...blocks, ""].join("\n\n"), { flag: "wx" });
    await fs.writeFile(join(vault, keywordFolder, `${keyword}.md`),
      `# ${keyword}\n\n## 의미\n\n${cards[0][2]}\n\n## 연결\n`, { flag: "wx" });
  }

  // 목록의 페이지 이동 버튼이 생기도록 첫 페이지 한도(50개)를 넘긴다.
  const conversions = [
    ["킬로미터와 미터", "km", "m", 1000],
    ["미터와 센티미터", "m", "cm", 100],
    ["센티미터와 밀리미터", "cm", "mm", 10],
    ["킬로미터와 센티미터", "km", "cm", 100000],
  ];
  const blocks = [];
  for (const [keyword, from, to, factor] of conversions) {
    const rule = `1 ${from}는 ${factor} ${to}입니다.`;
    await fs.writeFile(join(vault, keywordFolder, `${keyword}.md`),
      `# ${keyword}\n\n## 의미\n\n${rule}\n\n## 연결\n`, { flag: "wx" });
    for (const amount of [2, 3, 5, 8]) {
      blocks.push([
        `### ${amount} ${from}를 ${to}로 환산`, "", "> [!question] 문제",
        `> 길이가 ${amount} ${from}인 길은 몇 ${to}인가요?`, `^mia-q-${randomUUID()}`, "",
        "> [!mia]- 학습 정보", "> 유형: 계산형", `> 핵심: [[${keywordFolder}/${keyword}|${keyword}]]`,
        "> 보조:", `> 생성: ${timestamp}`, `> 수정: ${timestamp}`, "", "#### 정답", "",
        `${rule} 따라서 ${amount * factor} ${to}입니다.`,
      ].join("\n"));
    }
  }
  await fs.writeFile(join(vault, examples, subjects[0].name, "길이 단위.md"),
    ["# 길이 단위 문제은행", ...blocks, ""].join("\n\n"), { flag: "wx" });
}

async function prepare(root) {
  const vault = join(root, "vault");
  const userDataDir = join(root, "user-data");
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(vault);
  await fs.mkdir(userDataDir);
  const fixture = join(repo, "tests/fixtures/vault");
  for (const entry of await fs.readdir(fixture)) {
    await fs.cp(join(fixture, entry), join(vault, entry), { recursive: true, force: false, errorOnExist: true });
  }
  await writeExamples(vault);

  const config = join(vault, ".obsidian");
  const plugin = join(config, "plugins/mia-study");
  await fs.mkdir(plugin, { recursive: true });
  for (const name of ["main.js", "styles.css", "manifest.json"]) {
    await fs.copyFile(join(repo, name), join(plugin, name));
  }
  // 기본 문제 경로는 MIA이므로 격리 보관함에만 합성 문제 경로를 등록한다.
  await writeJson(join(plugin, "data.json"), { settings: { sourceRoots: [examples], keywordFolder } });
  await writeJson(join(config, "community-plugins.json"), ["mia-study"]);
  await writeJson(join(userDataDir, "obsidian.json"), {
    vaults: { [randomBytes(8).toString("hex")]: { path: vault, ts: Date.now(), open: true } },
  });
  return { vault, userDataDir };
}

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
const connectionTimeout = 30_000;

async function checkPort(port) {
  // HTTP로 응답하지 않는 리스너도 감지하고, 바인딩이 막힌 환경은 실행 전에 드러낸다.
  const probe = createServer();
  await new Promise((resolveProbe, reject) => {
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", () => {
      probe.close((error) => error ? reject(error) : resolveProbe());
    });
  }).catch((error) => {
    if (error.code === "EADDRINUSE") throw new Error(`CDP 포트 ${port}가 이미 사용 중입니다.`, { cause: error });
    throw new Error(`CDP 포트 ${port}를 열 수 없습니다: ${error.message}`, { cause: error });
  });
}

function launchObsidian(options, userDataDir) {
  const child = spawn(options.obsidian, [
    `--user-data-dir=${userDataDir}`,
    `--remote-debugging-port=${options.port}`,
  ], {
    detached: false,
    stdio: ["ignore", "ignore", "pipe"],
    // HOME을 바꾸면 macOS Obsidian이 원격 조작 포트를 열지 않으므로 환경 변수는 그대로 둔다.
    // 설정 격리는 --user-data-dir로 충분하다.
    env: process.env,
  });
  const run = { child, stderr: "", stopped: false, reason: "" };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { run.stderr = (run.stderr + chunk).slice(-4000); });
  run.done = new Promise((resolveDone) => {
    function finish(reason) {
      run.stopped = true;
      run.reason = reason;
      resolveDone();
    }
    child.on("error", (error) => {
      if (!child.pid) finish(`Obsidian 실행 오류: ${error.message}`);
      else run.stderr += `\nObsidian 자식 프로세스 오류: ${error.message}`;
    });
    child.once("exit", (code, signal) => finish(`Obsidian 종료: ${signal ?? code}`));
  });
  return run;
}

class CdpDisconnected extends Error {}

class Cdp {
  #socket;
  #nextId = 0;
  #pending = new Map();
  #events = new EventTarget();

  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (message.method) {
        this.#events.dispatchEvent(new CustomEvent(message.method, { detail: message.params }));
        return;
      }
      const pending = this.#pending.get(message.id);
      if (message.error) {
        const detail = message.error.message;
        const ErrorType = /context.*(destroyed|not found)|Cannot find context|target.*navigat/i.test(detail)
          ? CdpDisconnected : Error;
        pending?.reject(new ErrorType(`${pending.method}: ${detail}`));
      } else {
        pending?.resolve(message.result);
      }
    });
    const disconnect = () => {
      for (const pending of this.#pending.values()) {
        pending.reject(new CdpDisconnected(`${pending.method}: CDP 연결이 끊겼습니다.`));
      }
    };
    socket.addEventListener("close", disconnect);
    socket.addEventListener("error", disconnect);
  }

  static async connect(url, timeout) {
    const socket = new WebSocket(url);
    const cdp = new Cdp(socket);
    try {
      await new Promise((resolveConnection, reject) => {
        const listeners = new AbortController();
        const fail = () => finish(new CdpDisconnected("CDP WebSocket을 열 수 없습니다."));
        const timer = setTimeout(fail, timeout);
        function finish(error) {
          clearTimeout(timer);
          listeners.abort();
          if (error) reject(error);
          else resolveConnection();
        }
        const { signal } = listeners;
        socket.addEventListener("open", () => finish(), { signal });
        socket.addEventListener("error", fail, { signal });
        socket.addEventListener("close", fail, { signal });
      });
      return cdp;
    } catch (error) {
      cdp.close();
      throw error;
    }
  }

  send(method, params, timeout = 5000) {
    if (this.#socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new CdpDisconnected(`${method}: CDP가 연결되어 있지 않습니다.`));
    }
    const id = ++this.#nextId;
    let timer;
    return new Promise((resolveRequest, reject) => {
      timer = setTimeout(() => reject(new Error(`${method}: 응답 시간 초과`)), timeout);
      this.#pending.set(id, { method, resolve: resolveRequest, reject });
      this.#socket.send(JSON.stringify({ id, method, params }));
    }).finally(() => {
      clearTimeout(timer);
      this.#pending.delete(id);
    });
  }

  waitFor(method, timeout, signal) {
    return new Promise((resolveEvent) => {
      const listeners = new AbortController();
      function finish(event) {
        clearTimeout(timer);
        listeners.abort();
        resolveEvent(event?.detail ?? null);
      }
      const timer = setTimeout(finish, timeout);
      this.#events.addEventListener(method, finish, { signal: listeners.signal });
      signal.addEventListener("abort", () => finish(), { signal: listeners.signal });
    });
  }

  async evaluate(fn, args = [], timeout) {
    const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
    const response = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeout);
    if (response.exceptionDetails) {
      throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    }
    return response.result.value;
  }

  close() {
    this.#socket.close();
  }
}

async function connectPage(run, port, deadline = Date.now() + connectionTimeout) {
  let lastError = "보관함 page 대상을 찾지 못했습니다.";
  while (Date.now() < deadline) {
    if (run.stopped) throw new Error([run.reason, run.stderr.trim()].filter(Boolean).join("\n"));
    try {
      const timeout = Math.min(1000, Math.max(1, deadline - Date.now()));
      const response = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(timeout) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const targets = await response.json();
      // 시작 화면이 먼저 열리거나 새로고침이 진행 중이면 보관함 page가 나타날 때까지 기다린다.
      const target = targets.find(({ type, url, webSocketDebuggerUrl }) =>
        type === "page" && /\/index\.html(?:[?#]|$)/.test(url) && webSocketDebuggerUrl);
      if (target) return await Cdp.connect(target.webSocketDebuggerUrl, Math.min(2000, Math.max(1, deadline - Date.now())));
    } catch (error) {
      lastError = error.cause?.message ?? error.message;
    }
    await delay(200);
  }
  throw new Error(`CDP page 연결 시간 초과: ${lastError}${run.stderr ? `\n${run.stderr.trim()}` : ""}`);
}

async function waitForRenderer(cdp, vault, deadline) {
  while (Date.now() < deadline) {
    const renderer = await cdp.evaluate(() => {
      const app = globalThis.app;
      return {
        vault: app?.vault?.adapter?.getBasePath?.(),
        hasPlugins: Boolean(app?.plugins),
      };
    }, [], Math.min(2000, Math.max(1, deadline - Date.now())));
    if (renderer.vault && renderer.vault !== vault) {
      throw new Error("CDP 대상이 합성 보관함과 일치하지 않습니다.");
    }
    if (renderer.vault === vault && renderer.hasPlugins) return;
    await delay(150);
  }
  throw new Error("합성 보관함 초기화 시간 초과");
}

async function connectRenderer(run, port, vault) {
  const deadline = Date.now() + connectionTimeout;
  while (Date.now() < deadline) {
    const cdp = await connectPage(run, port, deadline);
    try {
      await cdp.send("Page.enable");
      await waitForRenderer(cdp, vault, deadline);
      return cdp;
    } catch (error) {
      cdp.close();
      if (!(error instanceof CdpDisconnected)) throw error;
      await delay(150);
    }
  }
  throw new Error("보관함 새로고침 후 CDP 재연결 시간 초과");
}

async function enablePlugin(cdp) {
  return cdp.evaluate(async () => {
    const app = globalThis.app;
    const plugins = app.plugins;
    // 신뢰 버튼과 같은 활성화 작업을 직접 수행하고, 임시 보관함의 첫 실행 창을 닫는다.
    const trustDialog = document.querySelector(".modal.mod-trust-folder");
    trustDialog?.querySelector(".modal-close-button")?.click();
    // Obsidian은 플러그인 매니페스트를 비동기로 읽으므로, 목록에 나타날 때까지 읽기를 반복한 뒤 켠다.
    for (let attempt = 0; attempt < 20 && !plugins.plugins["mia-study"]; attempt += 1) {
      if (!plugins.manifests?.["mia-study"]) await plugins.loadManifests?.();
      if (!plugins.isEnabled()) await plugins.setEnable(true);
      if (plugins.manifests?.["mia-study"]) await plugins.enablePluginAndSave("mia-study");
      if (!plugins.plugins["mia-study"]) await new Promise((done) => setTimeout(done, 250));
    }
    if (!plugins.plugins["mia-study"]) throw new Error("Major Study 플러그인을 불러오지 못했습니다.");

    let version = null;
    try {
      version = globalThis.require?.("obsidian")?.apiVersion ?? null;
    } catch {
      // Obsidian API 버전을 노출하지 않는 실행 환경에서는 null을 기록한다.
    }
    return typeof version === "string" ? version : null;
  }, [], 10_000);
}

async function applyDevice(cdp, options, size) {
  const [width, height] = size.split("x").map(Number);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width, height, screenWidth: width, screenHeight: height,
    deviceScaleFactor: options.scale, mobile: true,
  });
}

async function setMobile(session, size) {
  const { options } = session;
  let { cdp } = session;
  await applyDevice(cdp, options, size);
  const mobile = await cdp.evaluate(() => globalThis.app.isMobile);
  if (!mobile) {
    const cancelWait = new AbortController();
    const loaded = cdp.waitFor("Page.loadEventFired", 5000, cancelWait.signal);
    try {
      await cdp.evaluate(() => {
        if (typeof globalThis.app.emulateMobile !== "function") throw new Error("app.emulateMobile을 사용할 수 없습니다.");
        globalThis.app.emulateMobile(true);
      });
      await loaded;
    } catch (error) {
      if (!(error instanceof CdpDisconnected)) throw error;
    } finally {
      cancelWait.abort();
      cdp.close();
      session.cdp = null;
    }
    cdp = await connectRenderer(session.run, options.port, session.vault);
    session.cdp = cdp;
    await applyDevice(cdp, options, size);
  }

  const tablet = options.device === "tablet";
  const problems = await cdp.evaluate((tablet) => {
    const classes = document.body.classList;
    const required = ["is-mobile", tablet ? "is-tablet" : "is-phone"];
    const missing = required.filter((name) => !classes.contains(name));
    const problems = [];
    if (missing.length) problems.push(`body 클래스 누락: ${missing.join(", ")}`);
    if (tablet && classes.contains("is-phone")) problems.push("허용되지 않는 body 클래스: is-phone");
    return problems;
  }, [tablet]);
  // 요청한 기기 모드와 다르면 이 크기 전체를 실패로 처리한다.
  if (problems.length) {
    const deviceName = tablet ? "태블릿" : "휴대폰";
    throw new Error(`${size} ${deviceName} 모드 전환 실패(${problems.join(" / ")})`);
  }
}

async function openStudyView(cdp) {
  await cdp.evaluate(async () => {
    const app = globalThis.app;
    await new Promise((ready) => app.workspace.onLayoutReady(ready));
    if (!app.commands.executeCommandById("mia-study:open-mia-study")) {
      throw new Error("Major Study 열기 명령을 실행할 수 없습니다.");
    }
    app.workspace.leftSplit?.collapse();
    app.workspace.rightSplit?.collapse();
  }, [], 10_000);
}

async function prepareSize(session, size) {
  if (!session.cdp) session.cdp = await connectRenderer(session.run, session.options.port, session.vault);
  session.version = (await enablePlugin(session.cdp)) ?? session.version;
  await setMobile(session, size);
  session.version = (await enablePlugin(session.cdp)) ?? session.version;
  await openStudyView(session.cdp);
  if (!session.seeded) {
    await seedStudyData(session.cdp);
    session.seeded = true;
  }
}

const tabs = {
  dashboard: ["오늘", ".mia-dashboard-strips"],
  progress: ["학습현황", ".mia-progress-ratings"],
  questions: ["문제", ".mia-list .mia-row"],
  keywords: ["키워드", ".mia-keyword-grid .mia-keyword"],
};
const screens = [
  "dashboard", "dashboard-bottom", "progress", "progress-middle", "progress-bottom", "progress-guidance-open",
  "questions", "questions-filters-open", "questions-scrolled", "questions-bottom",
  "keywords", "keywords-expanded", "keywords-bottom",
  "study", "study-answer", "study-answer-bottom", "study-concepts-open", "study-night", "study-weak",
  "browse", "browse-answer", "interview-setup", "interview", "study-result", "modal-controls",
  "modal-appearance", "modal-appearance-bottom", "modal-study-settings", "modal-study-settings-advanced",
  "modal-study-settings-bottom", "question-detail", "question-detail-bottom", "question-preview",
  "question-connections", "question-metadata", "question-editor-new", "question-editor-edit",
  "subject-editor", "keyword-editor", "keyword-meaning", "confirm-delete", "target-date-editor", "subject-export",
  "recovery", "review-conflict", "settings-conflict", "settings-tab",
];

async function waitForScreen(cdp, selector, title) {
  // 크기·위치와 Markdown 내용이 잠시 유지된 뒤 캡처한다. 렌더링이 늦어도 5초에서 멈춘다.
  return cdp.evaluate(async (target, modalTitle) => {
    const deadline = performance.now() + 4800;
    let previous;
    let stableSince = performance.now();
    while (performance.now() < deadline) {
      const topModal = [...document.querySelectorAll(".modal-container > .modal")].at(-1);
      const titleMatches = !modalTitle || topModal?.querySelector(".modal-title")?.textContent.trim() === modalTitle;
      const scope = topModal ?? document;
      const node = titleMatches ? (topModal?.matches(target) ? topModal : scope.querySelector(target)) : null;
      if (node?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
        const rect = node.getBoundingClientRect();
        const scroll = [...scope.querySelectorAll(".mia-view, .mia-study-layout, .mia-detail-scroll, .modal-content")]
          .map(({ scrollTop, scrollHeight }) => [scrollTop, scrollHeight]);
        const current = JSON.stringify([rect.x, rect.y, rect.width, rect.height, node.textContent, scroll]);
        // 창 등장 애니메이션·버튼 색 전환이 끝나기 전에 찍히지 않도록, 끝이 있는 애니메이션이 모두 멈출 때까지 기다린다.
        const animating = document.getAnimations().some((animation) =>
          animation.playState === "running" && animation.effect?.getComputedTiming().endTime !== Infinity);
        if (current !== previous || animating) stableSince = performance.now();
        else if (performance.now() - stableSince >= 280) return true;
        previous = current;
      } else {
        previous = undefined;
      }
      await new Promise((next) => setTimeout(next, 50));
    }
    throw new Error(`렌더 안정 대기 시간 초과: ${target}`);
  }, [selector, title], 5000);
}

function click(cdp, selector, label) {
  return cdp.evaluate((target, text) => {
    const element = [...document.querySelectorAll(target)].find((node) =>
      !node.disabled && node.checkVisibility() && (!text || node.textContent.trim() === text));
    if (!element) throw new Error(`조작할 요소를 찾지 못했습니다: ${text ?? target}`);
    element.click();
  }, [selector, label]);
}

async function goToTab(cdp, route) {
  const [label, content] = tabs[route];
  const selector = `.mia-view.mia-route-${route}`;
  const inStudy = await cdp.evaluate(() => Boolean(document.querySelector(".mia-view.mia-route-study")));
  if (inStudy) {
    await click(cdp, ".mia-view .mia-focus-exit");
    await waitForScreen(cdp, ".mia-view.mia-route-dashboard");
  }
  const active = await cdp.evaluate((current) => Boolean(document.querySelector(current)), [selector]);
  if (!active) {
    await waitForScreen(cdp, ".mia-view .mia-nav");
    await click(cdp, ".mia-view .mia-nav button", label);
  }
  await waitForScreen(cdp, `${selector} ${content}`);
  await cdp.evaluate((current) => { document.querySelector(current).scrollTop = 0; }, [selector]);
}

const study = ".mia-view.mia-route-study";
const studyLayout = `${study} .mia-study-layout`;
const reveal = `${study} button.mia-reveal`;
const ratings = `${study} .mia-ratings button`;
const dashboardButtons = ".mia-route-dashboard button";
const targetDate = ".mia-target-date-modal";

async function startStudy(cdp, label = "시험(일반복습)모드 시작") {
  await goToTab(cdp, "dashboard");
  await click(cdp, dashboardButtons, label);
  await waitForScreen(cdp, studyLayout);
}

async function revealAnswer(cdp) {
  await waitForScreen(cdp, reveal);
  await click(cdp, reveal, "정답 보기");
  await waitForScreen(cdp, ratings);
}

async function rateCard(cdp, grade) {
  await revealAnswer(cdp);
  await cdp.evaluate(async (selector, rating) => {
    const view = globalThis.app.workspace.getLeavesOfType("mia-study-view")[0].view;
    const before = view.getState().queueIndex;
    const button = document.querySelector(`${selector}[data-grade="${rating}"]:enabled`);
    if (!button) throw new Error(`평가 버튼을 누를 수 없습니다: ${rating}`);
    button.click();
    const deadline = performance.now() + 9000;
    while (performance.now() < deadline) {
      if (view.getState().queueIndex !== before) return;
      await new Promise((next) => setTimeout(next, 50));
    }
    throw new Error(`평가 저장 후 다음 카드로 이동하지 못했습니다: ${rating}`);
  }, [ratings, grade], 10_000);
}

async function openTargetDate(cdp) {
  await goToTab(cdp, "progress");
  await click(cdp, ".mia-target-heading button", "목표일 추가");
  await waitForScreen(cdp, `${targetDate} form`);
}

async function seedStudyData(cdp) {
  await startStudy(cdp);
  for (const grade of [1, 2, 3, 1, 4, 2, 1, 3]) await rateCard(cdp, grade);
  await click(cdp, `${study} .mia-focus-exit`);
  await waitForScreen(cdp, ".mia-route-dashboard");

  await openTargetDate(cdp);
  await cdp.evaluate((selector) => {
    const form = document.querySelector(`${selector} form`);
    const date = new Date();
    date.setDate(date.getDate() + 21);
    const twoDigits = (value) => String(value).padStart(2, "0");
    form.querySelector('input[type="text"]').value = "지리학 복습 목표";
    form.querySelector('input[type="date"]').value =
      `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
  }, [targetDate]);
  await click(cdp, `${targetDate} button[type="submit"]`, "저장");
  await waitForScreen(cdp, ".mia-target-dates .mia-target-card");
}

const routeSelector = (route) => `.mia-view.mia-route-${route}`;
const detailModal = ".mia-detail-modal";
const detailScroll = `${detailModal} .mia-detail-scroll`;
const appearance = ".mia-appearance-modal";
const studySettings = ".mia-study-management-modal";
const resultModal = ".mia-result-modal";
const editorModal = ".mia-keyboard-modal";
const topModalSelector = ".modal-container > .modal";
const interviewSetup = { selector: ".modal.mia-setting-controls", title: "면접 연습" };

async function scrollScreen(cdp, selector, position, anchor) {
  await cdp.evaluate((target, where, landmark) => {
    const scroller = document.querySelector(target);
    if (!scroller) throw new Error(`스크롤 영역을 찾지 못했습니다: ${target}`);
    const limit = scroller.scrollHeight - scroller.clientHeight;
    if (landmark) {
      const node = scroller.querySelector(landmark);
      if (!node) throw new Error(`스크롤할 위치를 찾지 못했습니다: ${landmark}`);
      scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 3;
    } else {
      if (limit <= 0) throw new Error(`스크롤할 내용이 없습니다: ${target}`);
      scroller.scrollTop = where === "bottom" ? limit : Math.round(limit / 2);
      if (scroller.scrollTop <= 0) throw new Error(`스크롤하지 못했습니다: ${target}`);
    }
  }, [selector, position, anchor]);
}

async function openDetails(cdp, scroller, details, label) {
  await waitForScreen(cdp, details);
  const opened = await cdp.evaluate((selector) => document.querySelector(selector).open, [details]);
  if (!opened) await click(cdp, `${details} > summary`, label);
  const expanded = `${details}[open]`;
  await waitForScreen(cdp, expanded);
  await scrollScreen(cdp, scroller, null, `${expanded} > summary`);
  return expanded;
}

async function waitForDueWeakQuestion(cdp) {
  // 일반복습에서 만든 못 암기 카드는 첫 단기 간격이 지난 뒤 취약 시험에 나온다.
  const delayUntilDue = await cdp.evaluate(() => {
    const { store, fsrs, index } = globalThis.app.plugins.plugins["mia-study"];
    const now = new Date();
    const waits = index.registered.map(({ id }) => store.getReview(id))
      .filter((review) => review && [1, 2].includes(review.lastRating))
      .map((review) => fsrs.isDue(review, now) ? 0 : fsrs.nextReviewAt(review) - now);
    return waits.length ? Math.min(...waits) : null;
  });
  if (delayUntilDue === null || delayUntilDue > 60_000) {
    throw new Error("1분 안에 출제할 수 있는 취약 합성 문제가 없습니다.");
  }
  if (delayUntilDue > 0) await delay(delayUntilDue + 50);
}

async function openFocusedStudy(cdp, count) {
  await goToTab(cdp, "keywords");
  await cdp.evaluate((number) => {
    const app = globalThis.app;
    const plugin = app.plugins.plugins["mia-study"];
    const view = app.workspace.getLeavesOfType("mia-study-view")[0].view;
    const ids = plugin.index.registered.filter((question) =>
      question.coreKeywords.some((keyword) => keyword.label === "잔열"))
      .sort((left, right) => right.answerMarkdown.length - left.answerMarkdown.length)
      .slice(0, number).map((question) => question.id);
    if (ids.length !== number) throw new Error(`잔열 연결 문제 ${number}개가 필요합니다.`);
    // 집중 시험은 이미 평가한 합성 문제도 복습 기한과 무관하게 다시 제시한다.
    view.startReview(ids, "recall", true);
  }, [count]);
  await waitForScreen(cdp, reveal);
}

async function openDetail(cdp, reviewed = false) {
  await goToTab(cdp, "questions");
  if (reviewed) {
    await cdp.evaluate(async () => {
      const plugin = globalThis.app.plugins.plugins["mia-study"];
      const question = plugin.index.registered.find((item) => plugin.store.getReview(item.id)?.history.length);
      if (!question) throw new Error("복습 기록이 있는 합성 문제를 찾지 못했습니다.");
      await plugin.openQuestionDetail(question);
    });
  } else {
    await click(cdp, '.mia-route-questions .mia-list .mia-row [role="button"]');
  }
  await waitForScreen(cdp, `${detailScroll} .mia-history`);
}

async function openInterviewScreen(cdp, screen) {
  await goToTab(cdp, "dashboard");
  const hiddenOnPhone = await cdp.evaluate(() =>
    document.body.classList.contains("is-phone") &&
    ![...document.querySelectorAll(".mia-route-dashboard button")].some((button) =>
      button.textContent.trim() === "면접 연습" && button.checkVisibility()));
  if (hiddenOnPhone) return { skipped: "휴대폰에서 면접 연습 진입 버튼을 숨깁니다." };
  await click(cdp, dashboardButtons, "면접 연습");
  await waitForScreen(cdp, `${interviewSetup.selector} .modal-title`);
  if (screen === "interview-setup") return interviewSetup;

  await cdp.evaluate(() => {
    const row = [...document.querySelectorAll(".modal-container > .modal .setting-item")].find((item) =>
      item.querySelector(".setting-item-name")?.textContent === "자동 녹음");
    if (!row) throw new Error("면접 설정에서 자동 녹음 항목을 찾지 못했습니다.");
    row.querySelector(".checkbox-container.is-enabled")?.click();
  });
  await click(cdp, `${interviewSetup.selector} button`, "면접 시작");
  // 질문은 제목 요소가 아니라 질문 카드 안에 그려지므로, 연습 화면의 질문 카드를 기다린다.
  return ".mia-interview-overlay .mia-interview-practice .mia-interview-question";
}

const storageScreens = {
  recovery: ["미완료 저장 확인", ".mia-recovery-modal"],
  "review-conflict": ["보관된 평가 확인", ".modal", "기기 간 평가 차이"],
  "settings-conflict": ["보관된 설정 확인", ".modal", "보관된 설정 확인"],
};

async function openStorageScreen(cdp, screen) {
  await goToTab(cdp, "dashboard");
  await cdp.evaluate(async (scenario) => {
    const app = globalThis.app;
    const plugin = app.plugins.plugins["mia-study"];
    const { store } = plugin;
    const view = app.workspace.getLeavesOfType("mia-study-view")[0].view;
    const snapshot = structuredClone(await plugin.activeStudyStorage.loadData());
    if (!snapshot?.reviews) throw new Error("보관할 합성 학습 기록을 읽지 못했습니다.");

    // 서비스의 읽기 경로에 정상 형식의 사본을 한 번 전달한다. 보관함 파일은 그대로 둔다.
    const loadData = store.plugin.loadData;
    const readPending = store.recovery.readPending;
    try {
      if (scenario === "recovery") {
        store.recovery.readPending = () => snapshot;
      } else {
        if (scenario === "review-conflict") {
          const question = plugin.index.registered.find((item) => snapshot.reviews[item.id]?.history.length);
          if (!question) throw new Error("충돌 사본에 사용할 평가 기록이 없습니다.");
          const review = snapshot.reviews[question.id];
          const grade = review.lastRating === 1 ? 3 : 1;
          const alternate = plugin.fsrs.rate(undefined, grade, new Date(Date.parse(review.card.last_review) - 1000), question.id);
          snapshot.reviewConflicts = { ...snapshot.reviewConflicts, [question.id]: [alternate] };
        } else {
          const settings = structuredClone(store.settings);
          settings.targetRetention = settings.targetRetention === 0.85 ? 0.9 : 0.85;
          snapshot.settingsSync = {
            id: snapshot.settingsSync?.id ?? crypto.randomUUID(),
            ancestors: snapshot.settingsSync?.ancestors ?? [],
            conflicts: [{ id: crypto.randomUUID(), ancestors: [], settings }],
          };
        }
        store.plugin.loadData = async () => snapshot;
      }
      await store.load();
    } finally {
      store.plugin.loadData = loadData;
      store.recovery.readPending = readPending;
    }
    view.showDashboard();
  }, [screen]);
  const [button, selector, title] = storageScreens[screen];
  await waitForScreen(cdp, `${routeSelector("dashboard")} :is(.mia-storage-warning, .mia-sync-warning) button`);
  await click(cdp, dashboardButtons, button);
  return { selector, title };
}

async function showScreen(cdp, screen) {
  const [route] = screen.split("-");
  if (Object.hasOwn(tabs, route)) {
    const scroller = routeSelector(route);
    await goToTab(cdp, route);
    switch (screen) {
      case "dashboard-bottom":
      case "progress-bottom":
      case "keywords-bottom":
        await scrollScreen(cdp, scroller, "bottom");
        if (route === "progress") return `${scroller} .mia-progress-subjects`;
        if (route === "keywords") return `${scroller} .mia-keyword-grid .mia-keyword:last-child`;
        return scroller;
      case "progress-middle":
        await scrollScreen(cdp, scroller, null, ".mia-progress-ratings");
        return `${scroller} .mia-progress-ratings`;
      case "progress-guidance-open":
        return openDetails(cdp, scroller, ".mia-stat-guidance", "통계와 출제량 안내");
      case "questions-filters-open":
        return openDetails(cdp, scroller, ".mia-filter-panel", "검색·필터·정렬");
      case "questions-scrolled":
        await scrollScreen(cdp, scroller, "middle");
        return scroller;
      case "questions-bottom":
        await scrollScreen(cdp, scroller, "bottom");
        return `${scroller} .mia-pagination button:not(:disabled)`;
      case "keywords-expanded":
        return openDetails(cdp, scroller, ".mia-keyword-grid .mia-keyword:first-child .mia-keyword-questions", "연결 문제 보기");
      default:
        return scroller;
    }
  }

  switch (screen) {
    case "study":
    case "modal-controls":
      await startStudy(cdp);
      if (screen === "study") return reveal;
      await click(cdp, `${study} .mia-controls-help`, "조작 안내");
      return ".mia-controls-modal";
    case "study-answer":
    case "study-answer-bottom":
    case "study-concepts-open":
    case "study-night":
    case "question-preview":
      if (["study-answer-bottom", "study-concepts-open", "question-preview"].includes(screen)) await openFocusedStudy(cdp, 1);
      else await startStudy(cdp);
      await revealAnswer(cdp);
      if (screen === "study-answer-bottom") await scrollScreen(cdp, studyLayout, "bottom");
      if (screen === "study-concepts-open") return openDetails(cdp, studyLayout, ".mia-study-concepts");
      if (screen === "study-night") {
        await click(cdp, `${study} .mia-night-button[aria-pressed="false"]`);
        return `${study}[data-night="true"] .mia-ratings button`;
      }
      if (screen === "question-preview") {
        await click(cdp, `${studyLayout} .mia-related-open`);
        return ".mia-preview-modal";
      }
      return ratings;
    case "study-weak":
      await waitForDueWeakQuestion(cdp);
      await startStudy(cdp, "취약 문제 시험");
      return studyLayout;
    case "browse":
    case "browse-answer":
      await startStudy(cdp, "전체 암기 모드");
      // 전체 암기는 정답을 처음부터 보여 준다.
      return `${studyLayout} .mia-answer-section`;
    case "interview-setup":
    case "interview":
      return openInterviewScreen(cdp, screen);
    case "study-result":
      await openFocusedStudy(cdp, 3);
      for (let card = 0; card < 3; card++) await rateCard(cdp, 4);
      return resultModal;
    case "modal-appearance":
    case "modal-appearance-bottom":
      await goToTab(cdp, "dashboard");
      await click(cdp, '.mia-header button[aria-label="보기 설정"]');
      await waitForScreen(cdp, `${appearance} .modal-content`);
      if (screen.endsWith("-bottom")) await scrollScreen(cdp, `${appearance} .modal-content`, "bottom");
      return appearance;
    case "modal-study-settings":
    case "modal-study-settings-advanced":
    case "modal-study-settings-bottom":
      await goToTab(cdp, "dashboard");
      await click(cdp, '.mia-header button[aria-label="학습 설정"]');
      await waitForScreen(cdp, `${studySettings} .mia-settings-simple`);
      if (screen === "modal-study-settings") return `${studySettings} .mia-settings-simple`;
      await click(cdp, `${studySettings} .mia-settings-modes button`, "고급 설정");
      await waitForScreen(cdp, `${studySettings} .mia-settings-expert:not([hidden])`);
      if (screen.endsWith("-bottom")) {
        await scrollScreen(cdp, `${studySettings} .modal-content`, "bottom");
        return studySettings;
      }
      return `${studySettings} .mia-settings-expert:not([hidden])`;
    case "question-detail":
    case "question-detail-bottom":
    case "question-connections":
    case "question-editor-edit":
    case "confirm-delete":
      await openDetail(cdp, screen === "question-detail-bottom");
      switch (screen) {
        case "question-detail-bottom":
          await scrollScreen(cdp, detailScroll, "bottom");
          return `${detailScroll} .mia-history > div`;
        case "question-connections":
          await click(cdp, `${detailModal} button[data-action="connections"]`, "연결");
          return { selector: editorModal, title: "이어볼 질문 관리" };
        case "question-editor-edit":
          await click(cdp, `${detailModal} button[data-action="edit"]`, "편집");
          return { selector: editorModal, title: "질문 수정" };
        case "confirm-delete":
          await click(cdp, `${detailModal} button[data-action="remove"]`, "삭제");
          return { selector: ".mia-confirm-modal", title: "질문 삭제" };
        default:
          return detailModal;
      }
    case "question-metadata":
    case "keyword-meaning":
      await goToTab(cdp, "questions");
      await cdp.evaluate(async (name) => {
        const plugin = globalThis.app.plugins.plugins["mia-study"];
        const question = plugin.index.registered.find((item) => item.coreKeywords.length);
        if (!question) throw new Error("핵심 키워드가 있는 합성 문제를 찾지 못했습니다.");
        if (name === "question-metadata") plugin.editMetadata(question);
        else await plugin.openQuestionDetail(question);
      }, [screen]);
      if (screen === "question-metadata") return { selector: editorModal, title: "문제 학습 정보 편집" };
      await waitForScreen(cdp, `${detailModal} .mia-keyword-detail-list button`);
      await click(cdp, `${detailModal} .mia-keyword-detail-list button`);
      return ".mia-keyword-meaning-modal";
    case "question-editor-new":
      await goToTab(cdp, "questions");
      await click(cdp, ".mia-route-questions .mia-page-actions button", "질문 추가");
      return { selector: editorModal, title: "질문 추가" };
    case "keyword-editor":
      await goToTab(cdp, "keywords");
      await click(cdp, ".mia-keyword-toolbar button", "키워드 추가");
      return { selector: editorModal, title: "키워드 추가" };
    case "subject-editor":
    case "subject-export":
      await goToTab(cdp, "dashboard");
      await click(cdp, dashboardButtons, screen === "subject-editor" ? "과목 추가" : "출력");
      return screen === "subject-editor" ? { selector: editorModal, title: "과목 추가" } : ".mia-export-modal";
    case "target-date-editor":
      await openTargetDate(cdp);
      return targetDate;
    case "recovery":
    case "review-conflict":
    case "settings-conflict":
      return openStorageScreen(cdp, screen);
    case "settings-tab":
      await cdp.evaluate(() => {
        const { setting } = globalThis.app;
        setting.open();
        setting.openTabById("mia-study");
      });
      return '.modal.mod-settings .mia-keyboard-settings textarea[aria-label="문제 폴더"]';
    default:
      throw new Error(`화면 진입 코드가 없습니다: ${screen}`);
  }
}

async function resetScreen(cdp, screen) {
  await cdp.evaluate(async (modalSelector) => {
    const app = globalThis.app;
    app.plugins.plugins["mia-study"].activeInterview?.close();
    // Obsidian 모달은 닫힘 애니메이션이 끝난 뒤 DOM에서 빠지므로, 닫기 → 사라질 때까지 대기를 반복한다.
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    for (let pass = 0; pass < 10; pass++) {
      const modal = [...document.querySelectorAll(modalSelector)].filter((el) => el.isConnected && !el.closest(".modal-container.mod-closing")).at(-1);
      if (!modal) break;
      const cancel = modal.matches(".mia-confirm-modal") &&
        [...modal.querySelectorAll("button")].find((button) => button.textContent.trim() === "취소");
      const close = cancel || modal.querySelector(".modal-close-button");
      if (!close && modal.matches(".mod-settings")) app.setting.close();
      else if (close) close.click();
      else throw new Error("열린 모달에서 닫기 버튼을 찾지 못했습니다.");
      for (let t = 0; t < 30 && modal.isConnected; t++) await wait(100);
    }
    for (let t = 0; t < 30 && document.querySelector(modalSelector); t++) await wait(100);
    if (document.querySelector(modalSelector)) throw new Error("열린 모달을 모두 닫지 못했습니다.");
  }, [topModalSelector]);
  if (screen === "study-night" && await cdp.evaluate(() =>
    Boolean(document.querySelector('.mia-route-study .mia-night-button[aria-pressed="true"]')))) {
    await click(cdp, '.mia-route-study .mia-night-button[aria-pressed="true"]');
  }
  if (await cdp.evaluate((selector) => Boolean(document.querySelector(selector)), [study])) {
    // 학습 완료 뒤처럼 나가기 버튼이 없는 학습 화면은 뷰 API로 오늘 화면에 돌아간다.
    await cdp.evaluate((selector) => {
      const exit = document.querySelector(selector);
      if (exit) exit.click();
      else globalThis.app.workspace.getLeavesOfType("mia-study-view")[0].view.showDashboard();
    }, [`${study} .mia-focus-exit`]);
    await waitForScreen(cdp, routeSelector("dashboard"));
  }
  await cdp.evaluate(() => {
    for (const summary of document.querySelectorAll(
      ".mia-view :is(.mia-stat-guidance, .mia-filter-panel, .mia-keyword-questions)[open] > summary",
    )) summary.click();
  });
  if (Object.hasOwn(storageScreens, screen)) {
    await cdp.evaluate(async () => {
      const app = globalThis.app;
      await app.plugins.plugins["mia-study"].store.load();
      app.workspace.getLeavesOfType("mia-study-view")[0].view.showDashboard();
    });
    // 같은 탭의 비동기 렌더도 끝난 뒤 다음 화면을 연다.
    await waitForScreen(cdp, routeSelector("dashboard"));
  }
}

function readLayout(cdp) {
  return cdp.evaluate(() => {
    const view = document.querySelector(".mia-view");
    // 맨 위 모달을 측정하고, 열린 모달이 없으면 학습 뷰를 측정한다.
    const modals = [...document.querySelectorAll(".modal-container > .modal")];
    const scope = modals.at(-1) ?? view;
    const W = innerWidth, H = innerHeight;
    const label = (el) => (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= H) return false;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) return false;
      if (el.closest(".mia-sr-only, [aria-hidden='true']")) return false;
      // 접힌 details 안의 내용은 화면에 보이지 않는다(요약 줄 자체는 보인다).
      const closed = el.closest("details:not([open])");
      return !closed || el.closest("summary")?.parentElement === closed;
    };
    const targets = scope
      ? [...scope.querySelectorAll("button, select, textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range])")].filter(visible)
      : [];
    // 스크롤·overflow 조상에 잘려 실제로 보이는 부분만 남긴 사각형. 완전히 가려지면 null.
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      let left = r.left, top = r.top, right = r.right, bottom = r.bottom;
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const c = node.getBoundingClientRect();
        if (style.overflowX !== "visible") { left = Math.max(left, c.left); right = Math.min(right, c.right); }
        if (style.overflowY !== "visible") { top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); }
      }
      return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
    };
    const shown = (el) => rect(el).width >= 1 && rect(el).height >= 1;
    const layer = (el) => {
      for (let node = el; node && node !== scope; node = node.parentElement) {
        if (/^(fixed|sticky)$/.test(getComputedStyle(node).position)) return node;
      }
      return scope;
    };
    const fullHeight = (el) => el.getBoundingClientRect().height;
    targets.splice(0, targets.length, ...targets.filter(shown));
    const clipped = targets.filter((el) => rect(el).left < -1 || rect(el).right > W + 1).map(label);
    const small = targets.filter((el) => fullHeight(el) < 43.5).map((el) => `${label(el)} (${Math.round(fullHeight(el))}px)`);
    const truncated = targets.filter((el) => el.tagName === "BUTTON" && el.scrollWidth > el.clientWidth + 1).map(label);
    const overlaps = [];
    for (let i = 0; i < targets.length; i += 1) {
      for (let j = i + 1; j < targets.length; j += 1) {
        const a = targets[i], b = targets[j];
        if (a.contains(b) || b.contains(a)) continue;
        // 고정 막대(하단 탭 바, 모달 아래 버튼 줄) 밑으로 스크롤되어 지나가는 내용은 겹침으로 보지 않는다.
        if (layer(a) !== layer(b)) continue;
        const ra = rect(a), rb = rect(b);
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w > 2 && h > 2) overlaps.push(`${label(a)} ↔ ${label(b)}`);
      }
    }
    const titleRow = view?.querySelector(".mia-header > div:first-child");
    const chips = [...(view?.querySelectorAll(".mia-status-chips button") ?? [])].filter(visible);
    const stats = [...(view?.querySelectorAll(".mia-stats .mia-stat") ?? [])].filter(visible);
    return {
      bodyClasses: [...document.body.classList],
      overflowX: Boolean(view && view.scrollWidth > view.clientWidth + 1),
      layout: {
        scope: modals.length ? "modal" : "view",
        wordBreak: scope ? getComputedStyle(scope).wordBreak : null,
        headerTitleHeight: titleRow && visible(titleRow) ? Math.round(rect(titleRow).height) : null,
        chipRows: chips.length ? new Set(chips.map((el) => Math.round(rect(el).top))).size : null,
        statMaxHeight: stats.length ? Math.round(Math.max(...stats.map((el) => rect(el).height))) : null,
        // 측정 범위(모달 포함) 안 모든 통계 칸(.mia-stats의 자식) 최대 높이. 실제 크기 기준.
        anyStatMaxHeight: (() => {
          const cells = [...(scope?.querySelectorAll(".mia-stats > *") ?? [])].filter(visible).filter(shown);
          return cells.length ? Math.round(Math.max(...cells.map((el) => el.getBoundingClientRect().height))) : null;
        })(),
        // 모달 안 버튼 줄(보이는 자식이 모두 버튼인 묶음)이 폭을 채우는 최소 비율과 그 줄 이름.
        modalActionFill: (() => {
          if (!modals.length) return null;
          const parents = new Set(targets.filter((el) => el.tagName === "BUTTON").map((el) => el.parentElement));
          let worst = null;
          for (const parent of parents) {
            if (!parent || parent === scope || parent.matches(".modal-close-button, .modal-header, .modal-title")) continue;
            const kids = [...parent.children].filter((el) => visible(el) && shown(el));
            if (!kids.length || kids.some((el) => el.tagName !== "BUTTON") || kids.some((el) => el.matches(".modal-close-button"))) continue;
            const box = parent.getBoundingClientRect(); const cs = getComputedStyle(parent);
            const inner = box.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
            const rows = new Map();
            for (const k of kids) { const r = k.getBoundingClientRect(); const key = Math.round(r.top / 8); rows.set(key, [...(rows.get(key) ?? []), r]); }
            for (const rs of rows.values()) {
              const fill = (Math.max(...rs.map((r) => r.right)) - Math.min(...rs.map((r) => r.left))) / inner;
              if (!worst || fill < worst.fill) worst = { fill: Math.round(fill * 100) / 100, label: label(kids[0]) };
            }
          }
          return worst;
        })(),
        // 모양이 깨진 체크박스(가로세로 비율 0.8~1.25 밖이거나 16px 미만).
        badCheckboxes: [...(scope?.querySelectorAll("input[type=checkbox]") ?? [])].filter(visible).filter((el) => {
          const r = el.getBoundingClientRect(); const ratio = r.width / r.height;
          return r.width < 16 || r.height < 16 || ratio < 0.8 || ratio > 1.25;
        }).map((el) => { const r = el.getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)}`; }),
        // 모달 아래쪽 고정 버튼 줄과 모달 아래 끝 사이 틈(px). 틈으로 내용이 비친다.
        stickyFooterGap: (() => {
          if (!modals.length) return null;
          const modal = modals.at(-1); const mb = modal.getBoundingClientRect().bottom;
          const stickies = [...modal.querySelectorAll("*")].filter((el) => getComputedStyle(el).position === "sticky" && el.querySelector("button") && visible(el));
          return stickies.length ? Math.round(Math.max(...stickies.map((el) => mb - el.getBoundingClientRect().bottom))) : null;
        })(),
        // 문제 상세 관련 질문 줄에서 제목 칸이 차지하는 최소 폭 비율.
        detailRelatedRatio: (() => {
          const rows = [...(scope?.querySelectorAll(".mia-detail-related-row") ?? [])].filter(visible).filter(shown);
          const ratios = rows.map((row) => { const t = row.firstElementChild; return t ? t.getBoundingClientRect().width / row.getBoundingClientRect().width : 1; });
          return ratios.length ? Math.round(Math.min(...ratios) * 100) / 100 : null;
        })(),
        // 문제 목록 페이지 이동 막대의 position.
        paginationPosition: (() => { const el = view?.querySelector(".mia-pagination"); return el && visible(el) ? getComputedStyle(el).position : null; })(),
        // 모달 좌우 여백(px). 화면 가장자리에 붙거나 넘치면 음수·0에 가깝다.
        modalMargins: modals.length ? [Math.round(rect(modals.at(-1)).left), Math.round(W - rect(modals.at(-1)).right)] : null,
        // 이어볼 문제 줄에서 제목 버튼이 줄 폭을 차지하는 가장 작은 비율.
        relatedOpenRatio: (() => {
          const rows = [...(view?.querySelectorAll(".mia-related-item") ?? [])].filter(visible);
          const ratios = rows.map((row) => { const open = row.querySelector(".mia-related-open"); return open ? rect(open).width / rect(row).width : 1; });
          return ratios.length ? Math.round(Math.min(...ratios) * 100) / 100 : null;
        })(),
        // 키워드 탭 도구줄의 줄 수.
        keywordToolbarRows: (() => {
          const items = [...(view?.querySelectorAll(".mia-keyword-toolbar > *") ?? [])].filter(visible);
          return items.length ? new Set(items.map((el) => Math.round(rect(el).top))).size : null;
        })(),
        clipped, small, truncated, overlaps,
      },
    };
  });
}

async function captureShot(cdp, out, shot, scale) {
  shot.verified = false;
  const target = await showScreen(cdp, shot.screen);
  if (target.skipped) {
    if (!["interview-setup", "interview"].includes(shot.screen)) throw new Error(target.skipped);
    shot.skipped = target.skipped;
    return;
  }
  const { selector, title } = typeof target === "string" ? { selector: target } : target;
  await waitForScreen(cdp, selector, title);
  Object.assign(shot, await readLayout(cdp));
  shot.verified = await cdp.evaluate((current, text, modalSelector) => {
    const topModal = [...document.querySelectorAll(modalSelector)].at(-1);
    return [...document.querySelectorAll(current)].some((node) => {
      if (topModal && !topModal.contains(node)) return false;
      if (text && topModal?.querySelector(".modal-title")?.textContent.trim() !== text) return false;
      if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      let left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
      let top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
      for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const boundary = parent.getBoundingClientRect();
        if (style.overflowX !== "visible") { left = Math.max(left, boundary.left); right = Math.min(right, boundary.right); }
        if (style.overflowY !== "visible") { top = Math.max(top, boundary.top); bottom = Math.min(bottom, boundary.bottom); }
      }
      return right > left && bottom > top;
    });
  }, [selector, title, topModalSelector]);
  if (!shot.verified) throw new Error(`화면 확인 요소가 보이지 않습니다: ${title ?? selector}`);
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  const png = Buffer.from(data, "base64");
  const [width, height] = shot.size.split("x").map(Number);
  if (png.length < 24 || png.readUInt32BE(16) !== width * scale || png.readUInt32BE(20) !== height * scale) {
    throw new Error(`PNG 크기가 ${width * scale}x${height * scale}와 일치하지 않습니다.`);
  }
  await fs.writeFile(join(out, shot.file), png);
  shot.ok = true;
}

function recordShotError(shot, error) {
  shot.error = error.message.split("\n")[0];
  console.error(`${shot.size}/${shot.screen}: ${shot.error}`);
}

function writeManifest(out, manifest) {
  return fs.writeFile(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}

async function captureSize(session, out, shots) {
  const { size } = shots[0];
  let ready = false;
  let setupError;
  async function prepareWhenNeeded() {
    if (ready) return;
    try {
      await prepareSize(session, size);
      ready = true;
    } catch (error) {
      if (!(error instanceof CdpDisconnected)) setupError = error;
      throw error;
    }
  }

  for (const shot of shots) {
    try {
      if (session.interrupted) throw new Error("캡처 작업이 중단되었습니다.");
      if (setupError) throw setupError;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await prepareWhenNeeded();
          await captureShot(session.cdp, out, shot, session.options.scale);
          break;
        } catch (error) {
          if (!(error instanceof CdpDisconnected)) throw error;
          session.cdp?.close();
          session.cdp = null;
          ready = false;
          if (attempt === 1 || session.interrupted) throw error;
        }
      }
    } catch (error) {
      if (session.cdp) {
        try {
          Object.assign(shot, await readLayout(session.cdp));
        } catch {
          // 연결이 끊겼다면 성공적으로 읽은 마지막 화면 정보만 유지한다.
        }
      }
      recordShotError(shot, error);
    } finally {
      if (session.cdp && !session.interrupted) {
        try {
          await resetScreen(session.cdp, shot.screen);
        } catch (error) {
          shot.ok = false;
          shot.skipped = null;
          const reason = `화면 정리 실패: ${error.message.split("\n")[0]}`;
          recordShotError(shot, new Error(shot.error ? `${shot.error} · ${reason}` : reason));
          session.cdp.close();
          session.cdp = null;
          ready = false;
        }
      }
    }
  }
}

async function waitForChildExit(run) {
  let timer;
  try {
    await Promise.race([run.done, new Promise((expired) => { timer = setTimeout(expired, 5000); })]);
  } finally {
    clearTimeout(timer);
  }
}

async function stopChild(run) {
  if (!run || run.stopped || !run.child.pid) return;
  run.child.kill("SIGTERM");
  await waitForChildExit(run);
  if (!run.stopped) {
    run.child.kill("SIGKILL");
    await waitForChildExit(run);
    if (!run.stopped) throw new Error(`Obsidian PID ${run.child.pid} 종료를 확인하지 못했습니다.`);
  }
}

async function capture(options) {
  const pluginManifest = JSON.parse(await fs.readFile(join(repo, "manifest.json"), "utf8"));
  const session = { options, cdp: null, run: null, vault: null, version: null, interrupted: false };
  const groups = options.sizes.map((size) => options.screens.map((screen) => ({
    size, screen, file: `${size}-${screen}.png`, ok: false, verified: false, skipped: null,
    error: null, bodyClasses: [], overflowX: false, layout: null,
  })));
  const shots = groups.flat();
  const createdAt = new Date().toISOString();
  await fs.mkdir(options.out, { recursive: true });

  let root;
  let cleanupFailed = false;
  const interrupt = () => {
    session.interrupted = true;
    session.cdp?.close();
    if (session.run && !session.run.stopped) session.run.child.kill("SIGTERM");
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    await checkPort(options.port);
    root = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "mia-"));
    const { vault, userDataDir } = await prepare(root);
    session.vault = vault;
    if (session.interrupted) throw new Error("캡처 작업이 중단되었습니다.");
    session.run = launchObsidian(options, userDataDir);
    for (const group of groups) {
      if (session.interrupted) throw new Error("캡처 작업이 중단되었습니다.");
      await captureSize(session, options.out, group);
    }
  } catch (error) {
    for (const shot of shots) {
      if (!shot.ok && !shot.skipped && !shot.error) recordShotError(shot, error);
    }
  } finally {
    try {
      session.cdp?.close();
      await stopChild(session.run);
      if (root) {
        if (options.keep) console.log(`임시 폴더: ${root}`);
        else await fs.rm(root, { recursive: true, force: true });
      }
    } catch (error) {
      cleanupFailed = true;
      console.error(`임시 환경 정리 실패 (${root ?? "경로 미생성"}): ${error.message}`);
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
      await writeManifest(options.out, {
        createdAt, device: options.device, obsidianVersion: session.version, pluginVersion: pluginManifest.version, shots,
      });
    }
  }
  const ok = shots.filter((shot) => shot.ok).length;
  console.log(`캡처 성공 ${ok}/${shots.length} · ${options.out}`);
  // 현재 기기에서 건너뛴 화면을 뺀 모든 화면이 성공하고 정리까지 끝나야 0으로 끝난다.
  // 태블릿은 면접 화면도 보여야 하므로 건너뛴 화면이 있으면 실패로 본다.
  const skipAllowed = options.device === "phone";
  const complete = shots.every((shot) => shot.ok || (skipAllowed && shot.skipped)) && shots.some((shot) => shot.ok);
  return complete && !cleanupFailed ? 0 : 1;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  if (options.help) {
    console.log(usage);
    return 0;
  }
  if (options["print-config"]) {
    const { device, sizes, out, screens, scale, port, obsidian } = options;
    console.log(JSON.stringify({ device, sizes, out, screens, scale, port, obsidian }));
    return 0;
  }
  if (options["list-screens"]) {
    console.log(screens.join("\n"));
    return 0;
  }
  try {
    await fs.access(join(repo, "main.js"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    console.error("main.js가 없습니다. 저장소에서 npm run build를 먼저 실행하세요.");
    return 1;
  }
  if (options["prepare-only"]) {
    const paths = await prepare(resolve(options["prepare-only"]));
    console.log(JSON.stringify(paths));
    return 0;
  }
  return capture(options);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
