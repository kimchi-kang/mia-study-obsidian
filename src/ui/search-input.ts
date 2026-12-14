/** 낱자(ㄱ~ㅣ 호환 자모)로 끝나는지. "콘ㅂ"처럼 받침·초성만 친 순간이다. */
const TRAILING_JAMO = /[\u3131-\u318E]$/;

/** 한글 조합 중 이 값으로 검색하면 결과가 잠깐 0개로 깜빡이는지(낱자로 끝나는지). */
export function endsWithLoneJamo(value: string): boolean {
  return TRAILING_JAMO.test(value);
}

/**
 * 검색 입력 공통 처리. 한글 조합(IME) 중에도 완성된 글자까지는 바로 반영해
 * 결과가 한 글자 늦게 따라오지 않게 한다. 다만 "콘ㅂ"처럼 낱자로 끝나는 순간은
 * 결과가 잠깐 0개로 깜빡이므로 건너뛰고 직전 결과를 유지한다. 조합이 끝나면
 * 최종 값으로 한 번 더 반영한다. 지연(디바운스)은 두지 않는다 — 입력 직후의
 * 목록·시작 버튼이 항상 같은 검색어를 보도록 하기 위함이다.
 */
export function bindSearchInput(
  input: HTMLInputElement, update: (value: string) => void, render: () => void,
): void {
  let composing = false;
  // 이번 조합 중에 이미 반영한 값. 조합 끝의 값이 같으면 다시 그리지 않는다.
  let composedValue: string | null = null;
  // 조합 끝에 반영한 값과 시각. 일부 입력기(WebKit 등)는 compositionend 바로 뒤에 같은 값의 input을 한 번 더 보낸다.
  // 그 직후(0.1초 안)의 같은 값만 건너뛴다. 나중에 같은 말을 붙여 넣는 것은 반영해야 한다.
  let endedValue: string | null = null;
  let endedAt = 0;
  const publish = (value: string) => {
    update(value);
    render();
  };
  input.addEventListener("compositionstart", () => { composing = true; composedValue = null; endedValue = null; });
  input.addEventListener("compositionend", () => {
    composing = false;
    if (input.value !== composedValue) publish(input.value);
    composedValue = null;
    endedValue = input.value;
    endedAt = Date.now();
  });
  input.addEventListener("input", () => {
    if (!composing) {
      const repeated = endedValue !== null && input.value === endedValue && Date.now() - endedAt < 100;
      endedValue = null;
      if (!repeated) publish(input.value);
      return;
    }
    endedValue = null;
    if (endsWithLoneJamo(input.value)) return;
    composedValue = input.value;
    publish(input.value);
  });
}
