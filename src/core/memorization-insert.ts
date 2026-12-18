/**
 * 과목 전체로 시작한 암기 세션에, 세션을 시작한 뒤 그 과목에 새로 생긴 카드를 끼워 넣는다.
 *
 * - `ordered`는 그 과목 문제 ID를 기준 순서(Q번호 순, 번호가 없으면 파일 순)로 늘어놓은 것이다.
 * - 새 카드는 기준 순서에서 바로 앞에 오는 카드 뒤에 들어간다(예: Q49-1은 Q49 바로 뒤).
 * - 그 자리가 지금 보는 카드이거나 이미 지나간 곳이면 지금 카드 바로 다음에 넣어 놓치지 않게 한다.
 * - 이미 끝난 세션(위치가 큐 끝)에는 넣지 않는다.
 */
export interface MemorizationInsertResult {
  queue: string[];
  seed: string[];
  inserted: string[];
}

export function insertNewMemorizationCards(
  queue: readonly string[],
  queueIndex: number,
  seed: readonly string[],
  ordered: readonly string[],
): MemorizationInsertResult | null {
  if (queueIndex < 0 || queueIndex >= queue.length) return null;
  const known = new Set([...seed, ...queue]);
  const fresh = [...new Set(ordered)].filter(id => !known.has(id));
  if (!fresh.length) return null;
  const rank = new Map(ordered.map((id, position) => [id, position] as const));
  const next = [...queue];
  // 지금 카드 바로 다음 자리. 여러 장이 이 자리에 들어가면 기준 순서대로 이어 붙는다.
  let afterCurrent = queueIndex + 1;
  for (const id of fresh) {
    const own = rank.get(id) ?? 0;
    // 기준 순서에서 이 카드보다 앞이면서 큐에 있는 카드 중 가장 가까운 것 뒤에 넣는다.
    let at = 0;
    let anchorRank = -1;
    next.forEach((queued, position) => {
      const queuedRank = rank.get(queued);
      if (queuedRank !== undefined && queuedRank < own && queuedRank >= anchorRank) {
        anchorRank = queuedRank;
        at = position + 1;
      }
    });
    if (at <= queueIndex) at = afterCurrent;
    next.splice(at, 0, id);
    if (at <= afterCurrent) afterCurrent += 1;
  }
  return { queue: next, seed: [...seed, ...fresh], inserted: fresh };
}
