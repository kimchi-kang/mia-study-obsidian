# 모바일 화면 캡처

macOS에서 Node.js 24와 Obsidian이 필요하다. 저장소 루트에서 실행한다.
`main.js`가 없으면 먼저 `npm run build`를 실행한다.

```bash
npm run capture:mobile
npm run capture:mobile -- --list-screens
npm run capture:mobile -- --screens study-night,question-detail-bottom
npm run capture:mobile -- --sizes 375x812,390x844 --scale 2 --out artifacts/mobile-screens/qa
npm run capture:mobile -- --prepare-only artifacts/mobile-screens/prepared
```

기본 출력은 `artifacts/mobile-screens/<YYYYMMDD-HHMMSS>`에 저장된다.
기본 캡처는 화면 크기마다 오늘·학습현황·문제·키워드 탭, 학습과 편집 화면, 복구·충돌 창,
Obsidian의 Major Study 설정 등 47개 항목을 처리한다.
`--list-screens`로 지원 이름과 순서를 확인하고, `--screens`에 이름을 쉼표로 구분해 전달하면 해당 화면만 캡처한다.
`manifest.json`의 화면별 `verified`는 캡처 직전 확인 요소의 표시 여부를 기록한다.
휴대폰에서 면접 버튼이 숨겨진 경우 두 면접 항목에만 `skipped` 사유가 기록된다.
각 PNG의 배치 측정값과 화면 진입 오류도 매니페스트에서 확인할 수 있다.

실제 캡처에는 합성 보관함과 임시 사용자 데이터 폴더를 사용한다.
첫 크기를 캡처하기 전에 시험 모드로 합성 문제 8개를 평가하고 목표일을 추가한 뒤,
이후 크기에서도 같은 보관함 기록을 쓴다.
`--keep`을 주면 임시 폴더 경로를 출력하고 보존한다.
`--prepare-only`는 앱을 실행하지 않고 지정한 경로에 보관함과 설정을 만들며,
마지막 줄에 두 절대 경로를 JSON으로 출력한다. 새 경로나 빈 폴더를 지정한다.

## 태블릿

```bash
npm run capture:tablet
npm run capture:tablet -- --print-config
npm run capture:tablet -- --screens dashboard,question-detail --sizes 820x1180
```

`capture:tablet`은 `capture:mobile -- --device tablet`과 같다.
- 기본 크기는 768x1024·820x1180·1180x820이고, 결과는 `artifacts/tablet-screens/<YYYYMMDD-HHMMSS>`에 저장된다.
- 짧은 변이 600 미만인 크기는 받지 않는다. 크기마다 body에 `is-mobile`과 `is-tablet`이 있고 `is-phone`이 없는지 확인한다.
- 태블릿에서는 면접 화면도 보여야 하므로, 건너뛴 화면이 하나라도 있으면 실패(종료 코드 1)로 본다.
- `manifest.json`에는 `device`가 기록된다.
- `--print-config`는 앱을 실행하지 않고, 해석한 기기·크기·저장 폴더·화면·배율·포트·Obsidian 경로를 JSON으로 출력한다.
- 태블릿에서도 `wordBreak`는 `keep-all`이고(설정 탭은 Obsidian 설정 창이라 제외), 문제 상세 관련 질문의 제목 폭 비율(`detailRelatedRatio`)은 관련 질문이 화면에 보일 때만 기록되고(안 보이면 `null`), 기록되면 0.9 이상이다. 아래 "배치 측정값"의 나머지 수치 기준은 휴대폰에만 쓴다.

알려진 실패가 있다. 스크립트의 한계이며 플러그인 버그는 아니다. 그래서 지금은 기본 실행이 종료 코드 1로 끝나므로, 화면별 결과는 `manifest.json`에서 확인한다.
- 내용이 한 화면에 다 들어오는 일부 `*-bottom` 화면은 스크롤할 내용이 없어 실패한다.
- 가로 1180x820에서는 문제 상세가 모달 대신 오른쪽 패널로 열려, 상세 계열 화면 4개가 실패한다. 이 실패 기록에도 시간 초과 직후 현재 뷰에서 잰 `layout`이 남으므로, 오른쪽 패널의 배치는 그 값으로 확인한다.

기본 CDP 포트 9333이 사용 중이면 `--port`로 다른 포트를 지정한다.
다른 Obsidian 실행 파일은 `--obsidian`으로 선택한다.
전체 옵션은 `npm run capture:mobile -- --help`로 확인할 수 있다.

## 배치 측정값

375×812와 390×844에서 `layout`의 상단 제목 줄 높이(`headerTitleHeight`, 60px 이하),
상태 칩 줄 수(`chipRows`, 한 줄), 통계 카드 최대 높이(`statMaxHeight`, 76px 이하)를 확인한다.
키워드 도구줄(`keywordToolbarRows`)은 두 줄이며, 이어볼 문제의 제목 버튼 폭 비율(`relatedOpenRatio`)은 0.9 이상이다.
`wordBreak`는 맨 위에 열린 모달이나 현재 뷰에서 읽는다. Major Study 화면의 기대값은 `keep-all`이다.
`overflowX`는 `false`이고, `clipped`, `small`, `truncated`, `overlaps`는 빈 배열이어야 한다.
