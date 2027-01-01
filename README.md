# UnemployedGPT · Artificial Incompetence

[초대 전용 베타 운영 가이드](docs/private-beta.md)

한국어와 영어로 대답을 회피하는 코미디 앱. 사용자의 행동에 따라 바뀌는 16개 이름과 사용자가 선택하는 4개 말투를 조합합니다. 로컬 서버에 키가 있으면 Claude와 짧은 대화를 이어 갑니다.

## macOS에서 시작하기

ZIP을 풀고 터미널에서 이 파일이 들어 있는 폴더로 이동합니다. Node.js 20 이상과 npm이 필요합니다. npm install은 필요 없습니다. API 키는 아래 Claude 대화를 쓸 때만 필요합니다.

```sh
npm test
npm run dev
```

브라우저에서 http://127.0.0.1:4173 을 엽니다. 포트가 사용 중이면 `PORT=5173 npm run dev`로 실행합니다. 파일을 수정한 뒤 브라우저를 새로고침합니다. 서버 종료는 Ctrl+C입니다.

## Claude 대화 (선택)

서버에 키가 있으면 임시 채팅을 뺀 모든 대화가 Claude 대화입니다. 키가 없으면 로컬로만 답합니다. 키는 서버의 환경변수로만 넘기고 파일이나 브라우저 코드에는 두지 않습니다.

```sh
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
ANTHROPIC_AUTH_TOKEN="$(ant auth print-credentials --access-token)" npm run dev
```

로그인 토큰은 잠시 뒤 만료되므로, 인증 오류가 나면 서버를 다시 시작합니다. API 키를 쓴다면 macOS 키체인에 한 번 넣어 두고 실행할 때 꺼내면 셸 기록과 파일에 남지 않습니다.

```sh
security add-generic-password -a "$USER" -s anthropic-api-key -w
ANTHROPIC_API_KEY="$(security find-generic-password -s anthropic-api-key -w)" npm run dev
```

터미널에 `Claude chat: ready (claude-opus-5-6)`가 나온 뒤 페이지를 열면 상단에 Claude가 표시되고 바로 Claude가 답합니다. 보낼 때마다 지금 입력, 이 대화의 최근 Claude 문답 최대 6개, 말투와 이름이 Anthropic으로 가고 비용이 생길 수 있습니다. 서버에 키가 없으면 페이지가 열릴 때 그 이유를 알리고 로컬로 답합니다.

기본 모델은 claude-opus-5-6입니다(Phase 6B 블라인드 평가 결과). `UNEMPLOYEDGPT_CLAUDE_MODEL=claude-sonnet-5-6`처럼 서버 환경변수로 claude-sonnet-5-6이나 claude-haiku-5-5를 고를 수 있고, 그 밖의 값이면 서버가 시작하지 않습니다. 세 모델 모두 같은 설정(effort low, max_tokens 1024)으로 부릅니다. Opus는 토큰당 가격이 Haiku의 40배입니다. 지금 쓰는 모델은 `/api/status`의 `model`에서 볼 수 있습니다. 터미널에는 요청마다 결과, 모델, 메시지 개수, 걸린 시간이 한 줄씩 나오고, 대화 원문과 키는 남지 않습니다. 실제로 답한 모델은 사용 기록(`reply_shown`)의 `generatorVersion`에도 남습니다.

"로컬로 돌아가기"를 누르면 로컬 전용 새 채팅이 열리고, 새 채팅을 누르면 다시 Claude 대화입니다. 임시 채팅과 위기 표현은 항상 로컬입니다. 저장된 대화를 열어 이어 쓰면 그 대화의 최근 Claude 문답이 문맥으로 함께 갑니다.

Claude Code가 설치돼 있다면 같은 폴더에서 다른 터미널을 열고 `claude`를 실행합니다. 첫 작업은 다음처럼 요청할 수 있습니다.

> CLAUDE.md를 읽고 npm test를 실행해. 화면과 저장된 대화 형식을 유지하면서 decide()의 행동 판정 로직부터 독립 모듈로 분리해. 현재 자동 모드에서 ChatBRB가 다음 질문에도 계속 유지되는 이유를 설명하고, 한 번만 반응하도록 수정해. 재발 방지 테스트를 추가하고 변경 전후 동작을 알려줘. 배포하지 마.

## 편집 위치

| 파일 | 역할 |
|---|---|
| dist/index.html | 페이지 구조, 첫 화면의 테마 적용, 모듈 로드 |
| dist/style.css | 라이트·다크, 반응형 레이아웃 |
| dist/main.js | 브라우저에서 앱을 시작하는 진입점 |
| dist/app.js | 화면, 상태, 이벤트 연결 (`startApp`) |
| dist/content.js | 이름 16개, 말투 4개, 주제별 정규식과 한영 대사 (데이터만) |
| dist/behavior.js | 행동에 따라 이름을 고르는 규칙 |
| dist/safety.js | 진지 모드로 넘길 위기 표현 판정 |
| dist/text.js | 비교 전 텍스트 정규화 (전각, 둥근 따옴표, 분해된 한글) |
| dist/humor.js | 농담 후보 생성과 순위 매기기 |
| dist/model.js | 브라우저 내장 모델 호출 |
| dist/storage.js | 대화 기록(저장 형식 v2)과 테마 저장, 옛 형식 변환 |
| dist/events.js | 이 브라우저에만 남는 사용 기록 (농담 ID만, 대화 원문 없음) |
| dist/context.js | Claude에 보낼 이 대화의 문맥과 답변 언어 힌트 |
| dist/chat-client.js | 페이지의 유일한 네트워크 코드. 같은 출처의 로컬 서버에만 요청 |
| server/chat-api.js | 로컬 API (`/api/status`, `/api/chat`): 출처·형식·위기 표현·빈도 검사 |
| server/anthropic.js | 고정된 Anthropic 주소로 보내는 유일한 외부 요청 |
| server/claude-prompt.js | Claude 시스템 프롬프트와 버전 |
| dist/icons.js, art.js, share-card.js | 아이콘, 픽셀 아트, 공유 이미지 |
| tests/harness.mjs | 가짜 브라우저로 앱을 띄우는 테스트 드라이버 |
| tests/*.test.mjs | 기존 테스트, 현재 동작 고정 테스트, 버그 회귀 테스트, 저장·이벤트 테스트, Claude 대화 테스트 (가짜 서버, 실제 호출 없음) |
| docs/phase4-design.md | 저장 형식 v2와 이벤트 기록 설계 |
| docs/phase5-design.md | Claude 대화 설계 |
| dev.mjs | 로컬 전용 서버(정적 파일과 Claude API). 모듈을 추가하면 목록에 등록 |

**dist가 편집할 원본입니다.** 빌드 청소 명령으로 삭제하지 마세요. 버전 3의 커밋 `cce7173d969a2f10103827e94c093a5f425fff4a`에서 가져온 앱 파일을 ES 모듈로 나눴습니다. 번들러 없이 브라우저가 모듈을 바로 읽으므로 `npm run dev` 서버로 열어야 합니다. 이 폴더에서 수정해도 기존 사이트에는 반영되지 않습니다. 호스팅 연결 정보, Git 이력, 사용자 데이터는 제외했습니다.

## 직접 확인하기

- 새 채팅에서 “코드 고쳐줘”를 보내고 다시 답변을 누르면 ChatPTSD가 표시됩니다.
- 새 채팅에서 “왜???”를 보내면 ChatWTF가 됩니다. 상단 이름에서 수동 고정과 자동 모드를 전환합니다.
- 테마를 바꾸고 새로고침합니다. 공유 이미지의 색상과 한국어 줄바꿈도 확인합니다.
- 임시 채팅에서 보낸 질문이 새로고침 뒤 검색에 남지 않는지 확인합니다.
- 키 없이 실행하면 페이지가 열릴 때 "로컬 서버에 Claude 키가 없어서 로컬 답변을 써" 안내가 나오고 아무것도 보내지 않습니다.
- 개발자 도구의 localStorage에서 `unemployedgpt.events.v1`을 열어 보면 농담 ID만 있고 질문이나 답변 원문은 없습니다. 설정의 기록 삭제를 누르면 이 키도 사라집니다.

## 현재 한계

영어 입력과 영어 UI 조합에서만 브라우저의 준비된 LanguageModel을 시도합니다. 모델이 없거나 4.2초 안에 유효한 답이 없으면 각본으로 전환합니다. 한국어는 각본 기반입니다. Claude 대화 밖에서는 답변에 대화 맥락을 전달하지 않습니다. 계정, 원격 분석, 모델 훈련은 없습니다. 유료 API는 서버에 키가 있을 때 Claude 대화에서만 로컬 서버가 호출합니다. 이 서버는 개인 로컬 테스트용이라 공개 배포에는 별도 검토가 필요합니다. 사용 기록은 나중의 선호 학습을 위해 이 브라우저에만 쌓이고 밖으로 보내지 않습니다. 직접 테스트해 보기 전까지 내장 모델 품질과 위기 표현 탐지 정확도를 가정하지 마세요.
