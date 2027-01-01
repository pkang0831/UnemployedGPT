# Phase 6B: 모델 비교 실험

Phase 6A 프롬프트(`unemployed-chat-v2`)를 그대로 두고 Claude Haiku 5.5, Sonnet 5.6,
Opus 5.6이 같은 대화에 어떻게 답하는지 모은다. 개그 품질의 한계가 모델 때문인지
판단할 자료를 만드는 것이 목적이다. 평가는 외부 평가자(ChatGPT)가 블라인드로 한다.
이 폴더의 코드는 답변을 평가하거나 순위를 매기지 않는다.

production 코드(`dist/`, `server/`)와 system prompt는 바꾸지 않는다.

## 파일

| 파일 | 내용 |
|---|---|
| `comedy-eval.json` | 평가 시나리오 60개 (영어 45, 한국어 15, 카테고리 10개 × 6, 여러 턴 34개) |
| `model-capabilities.json` | 계정의 Models API에서 받은 세 모델의 지원 기능 (2026-12-31) |
| `run-comparison.mjs` | 실행: `--estimate`, `--mock`, `--live` |
| `analyze-results.mjs` | 평가가 끝난 뒤 분석 |
| `evaluation-schema.json` | 평가 결과 형식 (JSON Schema) |
| `evaluation-template.json` | 빈 평가 양식. 점수는 비어 있다 |
| `lib/` | 데이터셋, 어댑터, 실행기, 블라인드 배치, 평가 형식, 분석, 가짜 API |
| `tests/` | 평가 파이프라인 테스트 |
| `results/` | 실제 실험 결과 5개 파일 |

`results/`의 파일:

| 파일 | 내용 |
|---|---|
| `blind-responses.json` | 시나리오, 대화, 답변 A/B/C만. 모델 정보 없음 |
| `model-mapping.json` | 시나리오별 A/B/C의 실제 모델 |
| `generation-metrics.json` | 요청마다 토큰, 지연, 추정 비용, 상태, 재시도 |
| `experiment-manifest.json` | 버전, 해시, 파라미터, 무작위화 방법, 요청 수, 비용, 한계 |
| `evaluation-instructions.md` | 외부 평가자가 따를 기준과 순서 |

## 같은 조건을 지키는 방법

- 시나리오마다 production이 실제로 보낼 요청을 만든다.
  - 시스템 프롬프트: `server/claude-prompt.js`의 `buildSystemPrompt`
  - 문맥과 언어 힌트: `dist/context.js`의 `buildClaudeMessages`, `chooseLanguageHint`
  - 이름(mood): production 규칙(`dist/behavior.js`의 `decideMood`)이 고르는 값으로 데이터셋에 저장
- 요청 자체는 `server/anthropic.js`의 `requestClaudeReply`를 그대로 호출한다.
  `lib/adapter.mjs`는 그 함수에 넘기는 fetch에서 `model` 값만 바꾸고 usage를 읽는다.
- 세 모델 모두 같은 파라미터(`max_tokens` 1024, `effort` low)를 받는다.
  thinking은 보내지 않아 모두 기본값(adaptive)이다.
- 이전 assistant 턴은 미리 써 둔 것이고 세 모델에 똑같이 들어간다.

## 실행

```sh
node eval/run-comparison.mjs --estimate
node eval/run-comparison.mjs --mock
node --test eval/tests/*.test.mjs
```

실제 실험은 비용이 든다. 사용자 승인 뒤에만 실행한다. 인증은 production 서버와 같다.

```sh
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
ANTHROPIC_AUTH_TOKEN="$(ant auth print-credentials --access-token)" node eval/run-comparison.mjs --live
```

- 순서: 시나리오 × 모델 180개 작업을 시드로 섞어 실행한다. 동시에 2개, 시작 간격 300ms 이상.
- 재시도: 429, 5xx, 연결 실패, 60초 시간 초과만 최대 2번 더 시도한다.
  Retry-After가 있으면 그만큼(최대 30초), 없으면 2초, 8초 뒤다.
  거절, 잘림, 빈 답, 400 같은 실패는 재시도하지 않는다.
- 캐시: 끝난 작업은 `eval/.cache/`에 저장한다(Git 제외).
  - 다시 실행하면 성공했거나 최종 실패한 요청은 다시 부르지 않는다.
  - 일시적 실패로 끝난 요청만 다시 부른다.
  - 캐시 키에는 주소, API 버전, 모델, 파라미터, 시스템 프롬프트, 메시지가 모두 들어간다.
    그래서 데이터셋, 프롬프트, 파라미터가 바뀌면 캐시를 재사용하지 않는다.
- 비용: 모든 API 시도를 `eval/.cache/live/attempts.jsonl`에 남기고 합산한다.
  실제 청구액이 아니라 보고된 usage와 공식 가격으로 계산한 추정치다.
- `--mock` 결과는 `eval/.mock-results/`에만 쓴다(Git 제외). `results/`에는 실제 실험 결과만 둔다.

## 블라인드 배치

- 시나리오마다 A/B/C 순서를 시드로 정한다.
  - 카테고리마다 세 모델의 여섯 가지 순서를 한 번씩 쓴다.
  - 그래서 각 모델이 A, B, C에 카테고리당 2번, 전체 20번씩 온다.
- 배치는 답변이 생기기 전에 정해지므로 생성 순서나 결과와 무관하다.
- 시드와 방법은 manifest에 있고, `blind-responses.json`에는 없다.
- 답변은 생성된 그대로 둔다. 모델이 자기 이름을 말하면 metrics의 `self_identification`에 표시한다.
- 실패한 답변은 `null`이다. 세 모델이 모두 답한 시나리오가 주 평가 대상이다.

## 평가와 분석

평가자는 `results/evaluation-instructions.md`를 따른다. 평가 파일이 준비되면 아래처럼 분석한다.

```sh
node eval/analyze-results.mjs --evaluation path/to/evaluation.json --out eval/results/analysis.json
```

분석 규칙:
- 동점이면 공동 1위가 1점을 나눠 갖는다. all_bad면 모든 모델이 0점이다.
- 95% 신뢰구간은 시나리오 단위 paired bootstrap(2,000회)으로 구한다.
- 평가자가 AI 한 명이고 사람의 선호를 직접 잰 결과가 아니라는 한계를 결과에 함께 적는다.

## 보안

- 키와 토큰은 환경변수로만 읽고, 출력하거나 저장하지 않는다.
- 요청 헤더와 API 오류 본문은 저장하지 않는다. HTTP 상태 코드만 남긴다.
- 데이터셋은 평가용으로 쓴 대화다. 저장된 사용자 대화나 개인정보는 없다.
- 모델 답변은 텍스트로만 다루고 실행하지 않는다.
