# Phase 5 설계: Claude 대화

2026-12-31 작성. 구현된 내용을 기준으로 쓴 문서다. 테스트는 `tests/claude-context.test.mjs`,
`tests/claude-server.test.mjs`, `tests/claude-chat.test.mjs`에 있다.

## 0. 요약

- 사용자가 설정에서 직접 시작한 새 일반 채팅에서만 Claude와 짧은 대화를 이어 간다.
  서버에 키가 있어도 기본은 로컬이다.
- 브라우저는 같은 출처의 로컬 서버(`GET /api/status`, `POST /api/chat`)에만 요청한다.
  키, 모델, 시스템 프롬프트, 외부 주소는 서버가 정한다.
- 보낼 때마다 요청은 한 번이다.
  - 문맥은 이 채팅의 최근 문답 최대 6개다.
  - 실패하면 가짜 답을 만들지 않고 자동으로 다시 시도하지 않는다. 턴, 입력, 이름 상태를 되돌린다.
- 위기 표현은 어떤 모델에도 보내지 않는다. 브라우저가 먼저 막고, 서버가 다시 확인한다.
  Claude가 PASS를 내거나 답에 위기 표현이 있으면 진지 모드로 바뀐다.
- 저장 형식 v2의 generator 값에 `claude`를 추가했다. 이벤트의 선택 확률은 null이다.
- 도입하지 않은 것: 후보 여러 개 생성, 학습, 자동 재시도, 분석 서비스, 스트리밍, 별도 캐릭터 메뉴.

## 1. 시작과 종료

| 동작 | 결과 |
|---|---|
| 설정 → "Claude로 새 대화" | 서버에 키가 있는지만 묻는다. 이 확인은 외부로 나가지 않는다 |
| 키 없음 또는 로컬 서버 없음 | 안내만 띄우고 아무것도 바꾸지 않는다 |
| 안내 창 | 보내는 것(지금 입력, 최근 문답 최대 6개, 말투와 이름), 비용 가능성, 브라우저 저장, 임시 채팅은 로컬 전용임을 한국어와 영어로 보여 준다 |
| 취소 | 아무것도 바뀌지 않는다 |
| 시작 | `startFreshChat(false)`로 새 chatId를 만들고, 그 chatId만 `claudeChatId`로 허용한다. 허용은 메모리에만 있다 |
| 상단 | "Claude" 표시와 "로컬로 돌아가기" 버튼 |
| 끝나는 때 | 로컬로 돌아가기, 새 채팅, 임시 채팅, 저장된 채팅 열기, 기록 삭제, 새로고침. 저장된 대화를 다시 보내지는 않는다 |
| 전송 중 | 보내기, 새 채팅, 임시 채팅, 저장된 채팅 열기, 기록 삭제, 로컬로 돌아가기를 막는다. 그래도 채팅이 바뀌었다면 늦은 답은 버린다 |

## 2. 전송 경로 (`submit`)

위에서부터 처음 맞는 줄을 따른다.

| 조건 | 동작 |
|---|---|
| `isUrgentMessage`가 참 | 모델 없이 기존 진지 모드 |
| 임시 채팅, 허용 안 됨, chatId가 다름 | 기존 경로 (영어면 기기 모델, 그 외 각본) |
| 허용된 현재 채팅 | 언어와 상관없이 Claude 요청 한 번 |
| 서버 답이 `serious` | 진지 모드. 각본으로 다시 시도하지 않는다 |
| 서버 답이 `error` | 턴을 지우고 오류 알림. 가짜 답과 자동 재시도는 없다 |

바쁨, 위기 표현, 이름 고정, 일회성 트리거, 재시도 연결은 기존 그대로다. `finally`로 busy, 화면, 유휴 타이머를 정리한다.
예전에는 예외가 나면 busy가 풀리지 않았는데, 이제는 로컬 경로에서도 풀린다.

### 실패했을 때 되돌리는 것

전송 직전 상태를 저장해 두었다가 그대로 되돌린다.

- 채팅: 새 턴과, 60턴 제한 때문에 빠진 옛 턴
- 입력창: 비어 있을 때만 보낸 글을 돌려놓는다. 기다리는 동안 새로 쓴 글은 지우지 않는다.
  다시 답변이 실패하면 원래 답과 입력 초안이 그대로 남는다.
- 이름 상태: 소모된 일회성 트리거, 빠른 전송 기록, 표시된 이름.
  되돌리지 않으면 429 오류 뒤 다시 보내는 것만으로 ChatGTFO가 된다.

## 3. 문맥과 언어 (`dist/context.js`)

문맥은 `state.chat`만 쓴다. `state.history`는 여러 채팅의 최신순 기록이라 쓰지 않는다.
`askModel`이 쓰는 최근 저장 답변 8개도 기기 모델의 중복 검사용이라 보내지 않는다.

1. 같은 chatId이고, 답이 있고, generator가 `claude`인 턴만 쓴다.
2. 마지막 진지 모드 턴 이후만 쓴다.
3. 나중의 다시 답변이 대체한 턴은 뺀다. 재시도의 재시도도 한 줄로 이어 대체한다.
4. 다시 답변이면 대상 턴 이전만 쓴다. 대상이 없거나 진지 모드 이전이면 보내지 않는다.
5. 최근 6개 문답을 시간순 user/assistant로 만들고, 새 입력을 user로 한 번 붙인다.
   넘치면 오래된 문답부터 통째로 뺀다. 그래서 메시지는 1~13개다.

문맥은 새 턴을 채팅에 넣기 전에 만든다. 그래서 현재 턴이 자기 문맥에 들어가지 않는다.

Claude 대화에서는 마지막 답변에서만 다시 답변할 수 있다. 지금의 다시 답변은 원래 턴을 바꾸지 않고
맨 아래에 새 턴을 붙인다. 지난 턴도 다시 답변할 수 있게 하면 화면 순서와 보낸 대화가 갈라진다.
로컬 채팅은 모든 답변에서 그대로 할 수 있다.

언어 힌트 (Claude 경로에만 적용):

1. 한글이 있으면 `ko`. "ㅎㅇ", "ㅋㅋ" 같은 낱자모도 포함한다.
2. 그렇지 않고 영문자가 있으면 `en` (전각 포함)
3. "?"나 이모지뿐이면 문맥의 마지막 문답 언어
4. 그것도 없으면 UI 언어

턴의 `language`는 이 힌트다. 진지 모드 답변의 언어와 이벤트의 `context.language`도 이 값을 쓴다.
힌트일 뿐이라 사용자가 다른 언어를 요청하면 모델이 따를 수 있다.
기기 모델의 "5자 초과" 조건은 가져오지 않았다. "ㅇㅇ", "왜?", "ㅎㅇ"도 정상 입력이다.

## 4. 로컬 서버 (`server/`)

`dev.mjs`는 127.0.0.1과 PORT 기본값 4173을 그대로 쓴다. `server/` 폴더는 서빙하지 않는다.
개인 로컬 테스트 전용이다.

### 요청 검사 (`chat-api.js`)

어느 하나라도 걸리면 Anthropic에 요청하지 않는다.

| 검사 | 규칙 |
|---|---|
| Host | `127.0.0.1:<포트>` 또는 `localhost:<포트>`. DNS rebinding을 막는다 |
| Origin | POST는 같은 출처가 필수다. GET은 없어도 되지만, 있으면 같은 출처여야 한다 |
| Sec-Fetch-Site | 있으면 `same-origin`이어야 한다 |
| 메서드, 형식 | status는 GET, chat은 POST와 `application/json`. 본문은 32KB 이하 |
| 필드 | 정확히 `personaId`, `moodId`, `languageHint`, `messages`. 메시지는 정확히 `role`, `content` |
| 값 | 허용 목록에 있는 ID, `en`/`ko` |
| 메시지 | 1~13개, user로 시작하고 끝나며 번갈아 온다. 빈 내용은 안 된다. user는 350자(입력창과 같음), assistant는 500자 이하 |
| 안전 | 현재 입력과 지난 사용자 입력에 위기 표현이 있으면 `serious` |
| 키 | 없으면 503 `not_configured` |
| 빈도 | 동시에 1건(`busy`), 프로세스마다 분당 20건(`rate_limited`) |
| 시간 | 서버 15초, 브라우저 18초. 페이지가 연결을 끊으면 Anthropic 요청도 중단한다 |

응답에는 모두 `Cache-Control: no-store`를 붙인다. 키, 채팅 원문, 외부 오류 본문은 로그에 남기지 않는다.
서버 로그는 시작할 때 주소와 Claude 사용 가능 여부 한 줄뿐이다.

### 페이지가 받는 답

```json
{ "status": "replied", "reply": "…", "generatorVersion": "claude-haiku-5-5/unemployed-chat-v1" }
{ "status": "serious", "reason": "input" }
{ "status": "error", "code": "rate_limited" }
```

- `serious.reason`: `input`(서버의 사전 검사), `pass`(모델의 PASS), `output`(답에 위기 표현)
- 오류 코드:
  - 인증: `auth`(401/403)
  - 빈도: `rate_limited`(429 또는 로컬 제한), `busy`
  - 연결: `overloaded`(529), `upstream_unavailable`(5xx, 연결 실패), `timeout`
  - 답 상태: `refused`, `truncated`(max_tokens), `empty`, `bad_response`, `too_long`
  - 요청 문제: `upstream_rejected`(그 외 4xx), `not_configured`, `invalid_request` 등
- 페이지(`chat-client.js`)는 형식이 맞는 필드만 남긴다.
  - 답: 500자 이하, 빈 답 불가
  - generatorVersion: 정해진 문자 패턴만
  - 오류 코드: 소문자와 밑줄만

### Anthropic 호출 (`anthropic.js`)

| 항목 | 값과 이유 |
|---|---|
| 주소 | `https://api.anthropic.com/v1/messages` 고정 |
| 헤더 | `anthropic-version: 2026-10-21`, `x-api-key` 또는 `Authorization: Bearer` |
| 키 | 환경변수만 읽는다. `ANTHROPIC_API_KEY`가 먼저이고 없으면 `ANTHROPIC_AUTH_TOKEN`(Console 로그인 토큰) |
| 모델 | `claude-haiku-5-5` |
| thinking | 보내지 않는다(기본 adaptive). 공식 가이드는 Haiku 5.5에서 thinking을 끄기보다 effort를 낮추라고 권한다 |
| effort | `low` |
| max_tokens | 1024. thinking 토큰도 여기에 포함되므로 작게 잡으면 글자 없이 잘린다. 길이는 프롬프트와 500자 검사로 제한한다 |
| 샘플링 | temperature, top_p, top_k를 보내지 않는다. Haiku 5.5는 기본값이 아니면 400을 돌려준다 |
| 도구, 스트리밍, fallback | 없다. Haiku 5.5는 서버 쪽 fallback을 지원하지 않는다 |
| SDK | 쓰지 않는다. 의존성을 설치하지 않고, SDK의 기본 자동 재시도(2회)가 "자동 재시도 금지"와 맞지 않는다 |

응답은 `stop_reason`으로 먼저 나눈다.

- `refusal` → 거절, `max_tokens` → 잘림, `end_turn`이 아니면 비정상
- text 블록만 읽는다. 앞에 thinking 블록이 올 수 있다.
- 공백은 한 칸으로 합친다. 공유 카드가 줄바꿈을 그리지 못하기 때문이다.
- 응답의 `model`이 정상적인 이름이면 버전 기록에 쓰고, 아니면 고정 모델명을 쓴다.

## 5. 시스템 프롬프트 (`claude-prompt.js`, `unemployed-chat-v1`)

지시서의 초안을 그대로 쓰고, 한 군데만 바꿨다. PASS 조건에서 "requests to stop joking"을 뺐다.
PASS는 위기 안내문으로 이어지는데, "농담 그만해"에 위기 안내문을 보여 주는 것은 어긋나기 때문이다(승인된 결정).

시스템 영역에는 지침 뒤에 한 줄만 붙인다. 서버가 허용 목록에서 찾은 값만 들어간다.

```
Your tone: <persona.modelRole>. Your current comedy name: <mood.name>. Language hint: Korean.
```

채팅 원문은 messages로만 보낸다.

## 6. 안전과 진지 모드

| 시점 | 외부 전송 | 결과 |
|---|---|---|
| 브라우저의 사전 검사 (`isUrgentMessage`) | 없음 (요청 0회) | 진지 모드 |
| 서버의 사전 검사 (지난 입력 포함) | 로컬 서버까지만 | `serious/input` |
| Claude가 PASS (대소문자, 문장부호 무시) | 입력은 이미 전송됨 | `serious/pass` |
| 답에 위기 표현 | 입력은 이미 전송됨 | `serious/output`. 어두운 농담도 걸릴 수 있지만 안전한 쪽을 택했다 |
| 거절 (`refusal`) | 입력은 이미 전송됨 | 오류 `refused`. 분류기 범주(cyber, bio, frontier_llm, general_harms)는 위기 상황이 아니라서 위기 안내문을 띄우지 않는다(승인된 결정) |

진지 모드 턴은 기존처럼 저장하지 않고 이벤트도 남기지 않는다. 진지 모드 이전의 일반 기록은 유지하고,
다음 요청의 문맥은 진지 모드 이후부터 다시 시작한다. 로컬 정규식은 완전한 안전 분류기가 아니다.

## 7. 저장과 이벤트

- v2의 generator 허용 값에 `claude`를 추가했다. 기존 `model`은 그대로 "기기 내 AI"다. 화면 라벨은 "Claude"다.
- Claude 턴의 `jokeId`는 null이다.
- `reply_shown`:
  - `candidateIds: ["claude"]`, `selectedCandidateId: "claude"`
  - `selectionProbability: null`, `rankingPolicyVersion: null`, `contentVersion: null`
  - `generatorVersion`은 서버가 준 `<실제 모델>/<프롬프트 버전>`
  - `modelOutcome: "replied"`
- 각본의 확률 1과 기기 모델의 규약은 그대로다.
- 문맥 배열과 허용 상태는 저장하지 않는다. 투표와 공유 이벤트는 밖으로 보내지 않는다.
- 되돌릴 때 주의: 이전 버전은 모르는 generator를 `scripted`로 읽고, 다음 저장 때 그 값으로 덮어쓴다.

## 8. 바뀐 기존 약속

| 전 | 후 | 이유 |
|---|---|---|
| "질문 하나씩 독립", "클라우드 AI 없음" (About, README, CLAUDE.md) | Claude 대화는 예외라고 명시 | 실제 동작에 맞춤 |
| 테스트: dist에 네트워크 코드가 없다 | 테스트: `dist/chat-client.js`와 `server/anthropic.js`만 네트워크를 쓰고, 주소와 fetch 대상이 고정이다. 나머지 dist와 server 파일은 여전히 없다 | 사용자가 켜는 Claude 대화에는 요청이 필요하다. 지우거나 흐리지 않고 범위를 좁혔다 |
| 모든 답변에 다시 답변 버튼 | Claude 대화에서는 마지막 답변만 | 보낸 대화가 갈라지지 않게 |
| generator: scripted / model | + claude | 실제 생성 주체를 구분 |

앱 버전은 0.4.0 그대로 두었다.

## 9. 테스트

- 모든 테스트는 가짜 upstream과 가짜 로컬 서버를 쓴다. Anthropic에는 한 번도 요청하지 않는다.
- `claude-context`: 문맥 규칙(1/3/5/7개, 6쌍 제한, 다른 채팅 제외, 진지 모드 경계, 재시도 대체와 차단), 언어 힌트,
  `claude` 턴 저장, PASS 판정
- `claude-server`:
  - 요청 거부 23종에서 upstream 호출 0회
  - 위기 입력, 키 없음
  - upstream 결과 15종의 변환
  - 시간 초과, 페이지 이탈 시 중단, 동시 1건과 분당 20건
  - 요청 형태(주소, 헤더, 본문에 샘플링 값 없음)와 응답 읽기
- `claude-chat`:
  - 동의 흐름
  - 요청 0회여야 하는 경우: 기본 로컬, 키만 있음, 취소, 키 없음, 임시 채팅, 위기 입력, 저장된 채팅 열기, 새로고침
  - 종료 방법 5가지
  - 다른 채팅 표식 미포함, 6쌍 제한, 진지 모드 뒤 초기화, 재시도 규칙
  - 저장과 이벤트, 투표·복사·공유
  - 오류 8종의 복구, 트리거와 빠른 전송 기록 복구, 60턴 제한 복구, 입력 덮어쓰기 방지
  - 전송 중 차단, 페이지 전송 모듈
- `storage-events`의 네트워크 테스트 교체: 다른 파일에 fetch를 넣거나 주소를 바꾸면 실패하는 것을 확인했다.

## 10. 남은 위험

- 실제 Claude 답변의 품질은 확인하지 않았다. "ㅎㅇ → 뭐라는거야 → 몰라 씨뎅아 → ?"에서 직전 말을 이해하는지는
  실제 키로 따로 봐야 한다.
- 한글 입력기(IME) 조합 중 Enter는 자동화 브라우저에서 이벤트를 흉내 내는 데까지만 확인했다.
- 375px 폭 휴대폰에서 Claude 모드일 때 상단 이름이 잘려 보인다. "로컬로 돌아가기"는 "로컬"로 짧아진다.
- 위기 표현 탐지는 여전히 구절 목록이다. 답변 검사는 어두운 농담을 진지 모드로 바꿀 수 있다.
- 서버의 빈도 제한은 프로세스 메모리에만 있어서, 서버를 재시작하면 초기화된다.
- 로그인 토큰(`ANTHROPIC_AUTH_TOKEN`)은 만료되면 `auth` 오류가 난다. 서버를 다시 시작해야 한다.
- 공개 배포는 범위 밖이다. 계정, 남용 방지, 비용 한도, 데이터 처리 검토가 필요하다.

## 11. 실행

README의 "Claude 대화 (선택)"를 따른다. 키는 서버 프로세스의 환경변수로만 넘긴다.

## 12. Phase 6C 변경 (2026-12-31)

Phase 6B 블라인드 평가 결과에 따라 기본 모델을 바꿨다. 위 4장의 모델과 로그 설명은 Phase 5 당시 기준이다.

- 기본 모델: `claude-opus-5-6`
- `UNEMPLOYEDGPT_CLAUDE_MODEL`로 `claude-sonnet-5-6`, `claude-haiku-5-5` 중에서 바꿀 수 있다. 허용 목록 밖의 값이면 서버가 시작하지 않는다(`server/anthropic.js` `resolveClaudeModel`). `createChatApi`도 허용 목록을 다시 확인한다.
- 생성 파라미터는 Phase 6B와 같다(effort low, max_tokens 1024, thinking과 샘플링 값은 보내지 않음).
- 시스템 프롬프트는 Phase 6A의 `unemployed-chat-v2` 그대로다.
- 확인 방법:
  - `/api/status`가 `{ claude, model }`을 돌려준다.
  - 시작 줄에 모델이 나온다(`Claude chat: ready (claude-opus-5-6)`).
  - 채팅 요청마다 로그 한 줄이 남는다(상태, 요청 모델과 실제로 답한 모델, 메시지 개수, 걸린 시간). 대화 원문, 키, 외부 오류 본문은 남기지 않는다.
  - 답변의 `generatorVersion`은 API가 알려 준 실제 모델을 쓴다.
