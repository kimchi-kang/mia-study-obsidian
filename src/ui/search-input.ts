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
  const publish = (value: string) => {
    update(value);
    render();
  };
  input.addEventListener("compositionstart", () => { composing = true; composedValue = null; });
  input.addEventListener("compositionend", () => {
    composing = false;
    if (input.value !== composedValue) publish(input.value);
    composedValue = null;
  });
  input.addEventListener("input", () => {
    if (!composing) { publish(input.value); return; }
    if (endsWithLoneJamo(input.value)) return;
    composedValue = input.value;
    publish(input.value);
  });
}
