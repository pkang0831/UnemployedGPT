# Claude 작업 요청과 PR 검토

이 저장소의 기본 브랜치 main에서 issue_comment 이벤트를 받는다. 앱 변경은 feature/phase6c-opus에서 분기한다. 이 브랜치를 통합하거나 삭제할 때 워크플로의 checkout ref와 BASE도 함께 바꾼다. Mac에 켜 둔 Claude Code 세션은 사용하지 않는다.

## 처음 한 번

1. 워크플로 변경을 검토하고 main에 병합한다. GitHub Actions가 허용되어 있어야 한다.
2. [Actions secrets](https://github.com/pkang0831/UnemployedGPT/settings/secrets/actions)에 ANTHROPIC_API_KEY를 등록한다. 전용 제한 키를 권장한다. 이슈, 댓글, 코드에는 입력하지 않는다.
3. [Actions General](https://github.com/pkang0831/UnemployedGPT/settings/actions)에서 Workflow permissions 아래 Allow GitHub Actions to create and approve pull requests를 켠다. 저장소 전체에 영향을 주는 옵션이다. 이 워크플로는 PR 생성만 수행한다. 꺼져 있으면 브랜치 푸시 후 PR 생성이 거부될 수 있다.
4. [Codex 설정](https://chatgpt.com/codex/settings/code-review)에서 저장소를 연결하고 자동 리뷰를 All PRs로 켠다. 현재 대화와 독립적인 Codex 리뷰다. 자동 리뷰가 활성화되지 않거나 봇 PR이 제외되면 PR 링크로 직접 검토를 요청할 수 있다.

## 사용

pkang0831 계정으로 열린 일반 Issue를 만들고 같은 계정으로 다음 형식의 새 댓글을 등록한다. 본문과 댓글은 Anthropic으로 전송된다. 테스트용 가상 데이터만 쓴다.

    @claude implement README.md에 로컬 테스트 실행 방법을 한 줄 추가해 줘.

작업 요청을 승인하면 연결된 GitHub 도구로 이슈와 댓글을 대신 작성할 수 있다. PR 댓글, 편집한 댓글, 다른 계정, 재실행 버튼은 작업을 시작하지 않는다. 같은 요청을 새 댓글로 쓰면 별도 실행이고 새 비용이 생긴다. 다른 댓글의 지시를 자동으로 읽지 않는다.

Claude Code CLI는 Sonnet으로 소스 편집만 한다. 앱의 Opus 설정은 별개다. 작업당 최대 24턴과 추정 USD 2 중단 기준을 사용한다. 청구액 상한 보장은 없고 GitHub Actions와 Codex 비용이 별도로 생길 수 있다. 비밀 키는 편집 단계에만 전달된다. npm test는 별도 러너에서 실행한다. 테스트가 통과하면 새 브랜치와 PR을 만든다. 병합과 배포는 자동화하지 않는다.

## 확인 및 중지

[실행 목록](https://github.com/pkang0831/UnemployedGPT/actions/workflows/claude-task.yml)에서 edit, test, propose를 확인한다. 실패하면 원인을 고친 뒤 새 댓글로 요청한다. 작업이 없거나 허용 경로 밖이면 PR이 없을 수 있다. 생성된 diff에서 비밀값과 테스트 약화를 검토한다. 워크플로를 중지하려면 Actions에서 Disable workflow를 선택하고 진행 중인 실행은 따로 취소한다.

공식 문서
- https://code.claude.com/docs/en/cli-reference
- https://developers.openai.com/codex/integrations/github/
