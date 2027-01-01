# Phase 4 설계: 저장 형식 v2, 이벤트 기록, 피드백

2026-12-31 작성, 같은 날 구현. 이 문서는 구현된 내용 기준이다. 테스트는 `tests/storage-events.test.mjs`.

## 0. 요약

- 대화 기록은 새 키 `unemployedgpt.v2`에 저장한다. 배열 위치(n, m) 대신 문자열 ID(moodId, personaId, jokeId)를 쓴다.
- 기존 `lazy1` 기록은 처음 저장할 때 v2로 바꾼다. v2를 쓰고 다시 읽어서 확인된 뒤에만 옛 키를 지운다. 실패하면 옛 키를 그대로 두고 다음 시작 때 다시 시도한다.
- 이벤트는 `unemployedgpt.events.v1`에 이 브라우저 안에만 쌓는다. 질문이나 답변 원문은 넣지 않고 ID와 거친 특징만 넣는다.
- 답변마다 후보 전체의 순위, 고른 후보, 선택 확률, 응답 시간을 남긴다.
- 임시 채팅과 진지 모드는 기록도 이벤트도 남기지 않는다. "기록 삭제"를 누르면 이벤트까지 모두 지운다. 네트워크로 보내는 코드는 없다.
- LLM, ML 랭커, exploration(무작위 선택), 클라우드 DB는 넣지 않았다.

## 1. Joke ID 규칙

같은 농담의 번역이면 영어와 한국어가 ID 하나를 같이 쓴다. 언어마다 punchline이 다르면 언어별로 다른 ID를 쓴다.

| 종류 | ID 형식 | 예 |
|---|---|---|
| 번역 관계 (기본) | `<묶음>.<페르소나>` 또는 mood ID | `template-1.lazy`, `ptsd.1` |
| punchline이 다른 쌍 | 기본 ID 뒤에 `.en` / `.ko` | `template-3.lazy.en`, `template-3.lazy.ko` |

content.js에서 punchline이 다른 쌍에 `jokePerLanguage: true`를 달았다. ID는 `jokeIdFor`(humor.js)가 이 표시를 보고 정한다.

ID 규칙:

- 한 번 쓴 ID를 다른 농담에 다시 쓰지 않는다.
- 맞춤법이나 어감만 고치면 ID를 그대로 둔다. punchline이 바뀌면 새 ID를 만든다.
- 대사 문장이 바뀌면 `CONTENT_VERSION`을 올린다.

언어별 ID로 나눈 12쌍:

| 기본 ID | 영어 punchline | 한국어 punchline |
|---|---|---|
| `code.lazy` | 집에 가면 내일은 저절로 고쳐져 있을지도 | 내일도 안 되면 모레 하자 |
| `money.deepThinker` | 복리 이해하느라 파라미터를 썼으니 3달러 내놔 | 돈이 다가 아니라는 말은 돈 없을 때 한다 |
| `homework.seniorDev` | 저장소에 아직도 숙제가 없네 | 빈 파일이라 오류도 없어, 완벽해 |
| `career.seniorDev` | 쿠버네티스 써둬, 물어볼 때쯤 이직했을 테니 | 면접관이 모르는 프레임워크를 고르는 게 기술 |
| `meaning.lazy` | 난 네가 닫는 걸 잊은 탭에 살아 | 네가 닫으면 끝나는 나한테 그걸 물어? |
| `meaning.corporate` | 의미의 의미부터 정렬하자 | 인생의 의미는 다음 분기 과제로 넘김 |
| `food.deepThinker` | 포크가 12개인데 갈 길(fork)이 없네 | 메뉴 고르다 아침이 됨 |
| `template-1.deepThinker` | 아무것도 안 하는 선택지는 검토했어? | 깊이 고민하다 깊이 잠듦 |
| `template-3.lazy` | 널 믿어, 그래야 내가 안 하니까 | 몰라, 이 게으른 자식아 |
| `template-3.corporate` | 부재중이면서 출근 중, 그 정도로 헌신적 | 퇴근 후 답변, 퇴근하면 일 안 함 |
| `template-3.deepThinker` | 꿈에서 답이 왔는데 내가 스누즈 누름 | 꿈에서 답 찾았는데 알람이 울림 |
| `special.exact-repeat` | 같은 질문, 같은 월급 | 복사 붙여넣기까지 해야 돼? |

애매했던 5쌍(`template-2.deepThinker`, `template-3.seniorDev`, `dating.deepThinker`, `ai.seniorDev`, `cant.1`)은 승인에 따라 같은 ID로 둔다. 나머지 65쌍은 번역이다.

## 2. Storage Schema V2

| 키 | 내용 |
|---|---|
| `unemployedgpt.v2` | 설정과 대화 기록 (`lazy1`을 대신함) |
| `unemployedgpt.events.v1` | 이벤트 기록 |
| `appearance` | 테마 (그대로) |

```json
{
  "schemaVersion": 2,
  "settings": { "uiLanguage": "en", "personaId": "lazy" },
  "turns": [
    {
      "turnId": "7bc49905-1d2e-4f3a-9b8c-0a1e2d3f4b5c",
      "chatId": "c2f1a7d3-5e4b-4c69-8a0d-3b7e9f1c2d48",
      "createdAt": "2026-12-31T20:56:34.871Z",
      "language": "en",
      "personaId": "lazy",
      "moodId": "idgaf",
      "prompt": "solve some probelm for me",
      "reply": "I read “probelm” and immediately needed a nap.",
      "generator": "scripted",
      "jokeId": "template-1.lazy",
      "retryOfTurnId": null,
      "vote": null
    }
  ]
}
```

| 필드 | 타입 | 설명 | v1 대응 |
|---|---|---|---|
| `turnId` | string (UUID) | 턴 고유 ID. 이벤트가 이 값으로 턴을 가리킴 | 없음 |
| `chatId` | string | 같은 채팅의 턴끼리 같은 값 | `g` |
| `createdAt` | ISO 8601 또는 null | 답변이 끝난 시각. 변환된 옛 턴은 null | 없음 |
| `language` | `en` / `ko` | 답변 언어 | 없음 (답변에서 추정) |
| `personaId` | string | `lazy`, `corporate`, `seniorDev`, `deepThinker` | `m` |
| `moodId` | string | 이름 16개 중 하나 | `n` |
| `prompt`, `reply` | string | 원문. 화면과 검색에 필요 | `q`, `a` |
| `generator` | `scripted` / `model` | 답변을 만든 쪽 | `ai` |
| `jokeId` | string 또는 null | 각본 대사 ID. 모델 답변은 null | 없음 |
| `retryOfTurnId` | string 또는 null | "다시 답변"으로 생긴 턴이면 원래 턴 ID | 없음 |
| `vote` | `funny` / `meh` / null | 웃김 / 별로 / 없음 | `v` |

- `safe`는 뺐다. 진지 모드 턴은 저장하지 않기 때문이다. `saveState`는 위 필드만 쓰고, 진지 모드 턴은 넘겨받아도 쓰지 않는다.
- 최신 턴이 앞, 최대 60턴.
- ID는 `crypto.randomUUID()`로 만든다. 테스트는 startApp에 순번 생성기를 넘긴다.
- 랭킹은 저장된 `jokeId`를 바로 쓴다.

## 3. 기존 데이터 Migration

1. `unemployedgpt.v2`가 있고 읽을 수 있으면 그것을 검증해서 쓴다.
2. 없고 `lazy1`이 있으면 기존 검증을 거쳐 v2로 바꾼다. 메모리에서만 바꾸고 아직 쓰지 않는다.
3. 시작하자마자 저장하면서 v2를 쓰고, 다시 읽어서 같은지 확인한 뒤에만 `lazy1`을 지운다.
4. 쓰기나 확인이 실패하면 v2를 지우고 `lazy1`은 그대로 둔다. 앱은 변환된 기록으로 계속 동작하고, 다음 저장이나 다음 시작 때 다시 시도한다.

| v1 | v2 | 규칙 |
|---|---|---|
| `ko` | `settings.uiLanguage` | true면 `ko`, 아니면 `en` |
| `mode` | `settings.personaId` | 위치 → ID, 이상하면 `lazy` |
| `q`, `a` | `prompt`, `reply` | 그대로 |
| `m`, `n` | `personaId`, `moodId` | 위치 → ID, 이상하면 기본값 |
| `g` | `chatId` | `legacy-<g>`. 없으면 지금처럼 혼자인 채팅이라 새 ID |
| `ai` | `generator` | true면 `model` |
| `v` | `vote` | 1 → `funny`, -1 → `meh`, 0 → null |
| `safe: true` | (버림) | |
| 없음 | `language` | 답변에 한글이 있으면 `ko` |
| 없음 | `jokeId` | 각본 답변은 문장을 대사와 맞춰 찾음(`identifyJokeId`). 못 찾으면 null |
| 없음 | `createdAt`, `retryOfTurnId` | null. 모르는 것은 짐작하지 않음 |

옛 투표로 이벤트를 만들지 않는다. 시각도, 그때의 후보도 모르기 때문이다.

변환 전후 예시와 실패 경우는 테스트(`migration from storage v1`)에 그대로 들어 있다.

## 4. Event Logging

```json
{ "schemaVersion": 1, "events": [] }
```

### 공통 필드 (모든 이벤트)

| 필드 | 설명 |
|---|---|
| `eventId` | 이벤트 고유 ID (UUID) |
| `eventType` | 아래 6종 중 하나 |
| `schemaVersion` | 이벤트 형태 버전. 지금 1 |
| `timestamp` | 일어난 시각 (ISO 8601) |
| `sessionId` | 페이지를 열 때마다 새로 만든다. 메모리에만 있고 저장하지 않으니 방문끼리 연결되지 않는다 |
| `chatId`, `turnId` | 대화 기록과 연결 |
| `appVersion` | package.json 버전 (지금 0.4.0, 테스트가 일치 확인) |

### 이벤트 종류와 추가 필드

| eventType | 언제 | 추가 필드 |
|---|---|---|
| `reply_shown` | 답변이 화면에 나온 순간 | `context`, `generator`, `generatorVersion`, `rankingPolicyVersion`, `contentVersion`, `candidateIds`, `selectedCandidateId`, `selectionProbability`, `modelOutcome`, `responseLatencyMs` |
| `vote_changed` | 웃김 / 별로를 누르거나 취소 | `jokeId`, `previousVote`, `vote` |
| `reply_copied` | 복사 버튼 | `jokeId`, `method` |
| `share_clicked` | 공유 버튼 (공유 창이 열림) | `jokeId`, `trigger` |
| `share_image_downloaded` | 공유 창의 PNG 저장 | `jokeId` |
| `share_completed` | 공유 시트가 성공을 알림 | `jokeId`, `method` |

추가로 요청받은 필드는 해당되는 이벤트에만 있다. `rankingPolicyVersion`, `generatorVersion`, `candidateIds`, `selectedCandidateId`, `selectionProbability`, `responseLatencyMs`는 `reply_shown`에만 있다.

### 공유: 클릭과 완료를 구분

- `share_clicked`: 공유 창을 연 것뿐이다. 실제 공유가 아니다.
- `share_image_downloaded`: PNG 다운로드를 시작했다. 파일을 실제로 보관했는지는 페이지가 알 수 없다.
- `share_completed`: `navigator.share`가 성공으로 끝났을 때만 남긴다. 사용자가 공유 시트를 취소하면 남기지 않는다.

### 중복 방지

- 같은 `eventId`는 한 번만 저장한다.
- `reply_shown`은 턴마다 한 번이다. 화면을 다시 그려도 다시 남기지 않는다.
- 클릭 이벤트(복사, 공유 3종)는 같은 턴에서 같은 내용이 1초 안에 다시 오면 버린다. 더블클릭 때문이다.
- 투표는 매번 값이 실제로 바뀌는 것이라 시간으로 거르지 않는다.
- 쓰기 직전에 저장소를 다시 읽고 붙인다. 탭이 여러 개여도 덮어쓰기를 줄인다.

### 용량과 보존 기간

- 최대 1,000개, 30일. 쓸 때마다 오래된 것부터 지운다.
- 저장 공간이 차면 오래된 절반을 지우고 한 번 더 쓴다. 그래도 안 되면 그 이벤트는 버린다. 이벤트 때문에 대화가 멈추지 않는다.
- 크기: 아래 `reply_shown` 예시(후보 4개)가 공백 없이 약 0.8KB다. 1,000개면 1MB가 안 된다.

## 5. Candidate Impression Tracking

이벤트 예시 (IDGAFGPT 고정, Lazy, 영어, 주제 없음, 브라우저 모델 없음):

```json
{
  "eventId": "9c78f6f2-6a59-460b-8e73-2bd406857ac5",
  "eventType": "reply_shown",
  "schemaVersion": 1,
  "timestamp": "2026-12-31T20:56:34.871Z",
  "sessionId": "986f1f9b-f1cc-4c4b-b0e5-e240fa495622",
  "chatId": "c2f1a7d3-5e4b-4c69-8a0d-3b7e9f1c2d48",
  "turnId": "7bc49905-1d2e-4f3a-9b8c-0a1e2d3f4b5c",
  "appVersion": "0.4.0",
  "context": {
    "language": "en",
    "personaId": "lazy",
    "moodId": "idgaf",
    "moodSource": "pinned",
    "topicId": null,
    "promptLengthBucket": "normal",
    "retryOfTurnId": null
  },
  "generator": "scripted",
  "generatorVersion": "scripted-v1",
  "rankingPolicyVersion": "recency-v1",
  "contentVersion": "2026-12-31",
  "candidateIds": ["template-1.lazy", "template-2.lazy", "template-3.lazy.en", "idgaf.1"],
  "selectedCandidateId": "template-1.lazy",
  "selectionProbability": 1,
  "modelOutcome": "no_reply",
  "responseLatencyMs": 479
}
```

모델 답변이면 이렇게 달라진다:

```json
{
  "generator": "model",
  "generatorVersion": "browser-model-prompt-v1",
  "rankingPolicyVersion": null,
  "contentVersion": null,
  "candidateIds": ["model"],
  "selectedCandidateId": "model",
  "selectionProbability": null,
  "modelOutcome": "replied",
  "responseLatencyMs": 1200
}
```

| 필드 | 값 |
|---|---|
| `candidateIds` | 생성된 후보 전체를 순위대로. 1번이 보여준 답이다. 모델 답변은 후보 하나(`model`) |
| `selectionProbability` | 각본 랭킹은 무작위가 없어서 1번 후보가 뽑힐 확률이 실제로 1이다. 그래서 1. 모델이 이 문장을 쓸 확률은 모르므로 null. 확률을 지어내지 않는다 |
| `generatorVersion` | 각본은 후보를 만드는 방식(`scripted-v1`). 모델은 브라우저가 모델 버전을 알려주지 않아서 우리 프롬프트와 제한값의 버전(`browser-model-prompt-v1`) |
| `rankingPolicyVersion` | 지금 랭킹 규칙(`recency-v1`). 모델 답변은 null |
| `modelOutcome` | `not_tried` 한국어라 시도 안 함 / `no_reply` 모델이 없거나 쓸 수 없는 답 / `timeout` 4.2초 초과 / `replied` |
| `responseLatencyMs` | 보내기부터 답이 나올 때까지. 470ms 표시 지연이 포함됨 |
| `moodSource` | `pinned` / `trigger` / `retry` / `rule` / `default` |
| `promptLengthBucket` | `tiny` 3자 미만 / `normal` 3~100자 / `long` 100자 초과. 원래 길이는 남기지 않음 |

후보 문장은 남기지 않는다. 템플릿 문장에는 사용자가 쓴 단어가 들어가기 때문이다.

## 6. Explicit & Implicit Feedback

```json
{
  "eventId": "3f0a9c1e-8d2b-4e57-a6c4-91b0e3d7f285",
  "eventType": "vote_changed",
  "schemaVersion": 1,
  "timestamp": "2026-12-31T20:56:40.112Z",
  "sessionId": "986f1f9b-f1cc-4c4b-b0e5-e240fa495622",
  "chatId": "c2f1a7d3-5e4b-4c69-8a0d-3b7e9f1c2d48",
  "turnId": "7bc49905-1d2e-4f3a-9b8c-0a1e2d3f4b5c",
  "appVersion": "0.4.0",
  "jokeId": "template-1.lazy",
  "previousVote": null,
  "vote": "funny"
}
```

다른 피드백 이벤트는 공통 필드에 아래만 더한다.

```json
{ "eventType": "reply_copied", "jokeId": "template-1.lazy", "method": "clipboard" }
{ "eventType": "share_clicked", "jokeId": "template-1.lazy", "trigger": "reply_button" }
{ "eventType": "share_image_downloaded", "jokeId": "template-1.lazy" }
{ "eventType": "share_completed", "jokeId": "template-1.lazy", "method": "web_share" }
```

- `method`(복사): `clipboard` 또는 복사 창을 띄운 `fallback_dialog`.
- `trigger`(공유): 답변 아래 버튼 `reply_button`, 상단 버튼 `header_button`.

"다시 답변"은 따로 이벤트를 만들지 않는다. 새 턴의 `reply_shown`에 `context.retryOfTurnId`와 `moodSource: "retry"`가 들어갈 뿐이다. 부정 신호로 해석하지 않는다(neutral).

| 신호 | 지금 해석 |
|---|---|
| 웃김 / 별로 | 사용자가 직접 표시한 긍정 / 부정 |
| 복사, PNG 저장, 공유 완료 | 정하지 않음. 데이터를 보고 나중에 정함 |
| 다시 답변 | neutral. 고정 이름이 없으면 재시도 답변은 ChatPTSD로 나와서 원래 답과 같은 조건의 비교도 아님 |
| 다음 질문까지 걸린 시간 | 정하지 않음. 저장하지 않고 `reply_shown` 시각 차이로 계산 가능 |

## 7. Data Privacy

1. 로컬 저장만 쓴다. 네트워크로 보내는 코드가 없고, dist에 `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`, `EventSource`가 없음을 테스트가 확인한다. (Phase 5에서 사용자가 켜는 Claude 대화용 두 파일만 예외가 됐다. `docs/phase5-design.md` 8장)
2. 이벤트에는 질문, 답변, 키워드 원문이 없다. 테스트가 확인한다.
3. 저장된 턴만 이벤트를 남긴다. 임시 채팅과 진지 모드 턴은 저장되지 않으므로 이벤트도 없다. 진지 모드 답변을 복사해도, 모델이 PASS를 내도 마찬가지다.
4. "기록 및 즐겨찾기 삭제"는 턴, 이벤트, 남아 있을 수 있는 `lazy1`을 모두 지운다. 설정(언어, 말투)은 남긴다.
5. 보존: 기록 60턴, 이벤트 1,000개 또는 30일.
6. 식별자는 무작위 UUID뿐이다. 사용자 ID, 기기 지문, IP는 없다.
7. "작동 원리" 문구에 사용 기록 저장 안내를 추가했다 (승인된 문구).

## 8. Reward Model 및 Preference Learning 확장성

- `reply_shown` 하나가 (상황 특징, 후보 목록, 고른 후보, 선택 확률) 한 줄이다. 투표와 공유는 `turnId`로 붙인다.
- 라벨은 저장하지 않는다. 일어난 일만 저장하고 라벨 규칙은 나중에 계산한다. 첫 규칙은 투표만 쓴다.
- topic, mood, persona가 따로 들어 있어 셋을 함께 조건으로 쓸 수 있다.
- 랭커를 바꾸면 `rankingPolicyVersion`을 올린다. 방금 쓴 대사를 다음에 내지 않는 규칙은 유지한다.
- 한계: 지금 랭킹은 무작위가 없어서, 보여주지 않은 후보가 얼마나 웃겼을지는 알 수 없다. 오프라인 평가에 exploration이 필요해지면 사용자 경험이 달라지는 일이라 그때 따로 정한다.

## 9. 구현 위치

| 파일 | 내용 |
|---|---|
| `dist/content.js` | `jokePerLanguage` 12쌍, `CONTENT_VERSION` |
| `dist/humor.js` | `jokeIdFor`, `identifyJokeId`, joke ID 기준 랭킹, 버전 상수 |
| `dist/storage.js` | v2 읽기·쓰기·검증, v1 변환, `completeLegacyMigration` |
| `dist/events.js` | 이벤트 저장소 (중복, 용량, 보존, 삭제) |
| `dist/app.js` | v2 턴, 이벤트 기록 위치, 안내 문구 |
| `tests/storage-events.test.mjs` | 위 내용 전체 |
