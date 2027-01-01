# 초대 전용 베타 운영

기본 npm start는 로컬 전용이다. 베타는 신뢰할 수 있는 HTTPS 프록시 뒤에서 Node 24 프로세스 한 개로만 실행한다. 컨테이너 교체 시 기존 프로세스를 먼저 내린다. 동시 배포나 복제본 간에는 한도가 동기화되지 않는다.

## 환경 설정

- BETA_ORIGIN은 https://beta.example.org 형식으로 입력한다. 끝에 슬래시를 붙이지 않는다.
- BETA_INVITE는 영숫자와 _ 및 - 로 이루어진 32~128자 공유 코드다. openssl rand -hex 32 등으로 생성한다.
- ANTHROPIC_API_KEY와 초대 코드는 호스트의 비밀 설정에 등록한다. 이미지나 저장소, URL에 넣지 않는다.
- BETA_DAILY_CALLS는 UTC 하루 전체 호출 시도 한도다. 기본값 100이며 실패도 포함한다. 금액 한도는 별도로 공급자 쪽에서 관리한다.
- BETA_DATA_DIR은 쓰기 가능한 영구 볼륨의 절대 경로다. Docker 기본값은 /data다. usage.json에는 날짜와 횟수만 저장한다. 파일이 손상되거나 쓰기가 실패하면 Claude 호출을 차단한다. 볼륨을 삭제하면 한도가 초기화된다.

## 실행 예시

위 환경 변수를 호스트에 설정한 뒤 실행한다.

```sh
docker build -t unemployed-beta .
docker run --name unemployed-beta --rm -p 127.0.0.1:4173:4173 \
  -v unemployed-usage:/data -e BETA_ORIGIN -e BETA_INVITE \
  -e ANTHROPIC_API_KEY -e BETA_DAILY_CALLS unemployed-beta
```

프록시에서 원래 Host를 보존하고 X-Forwarded-Proto를 https로 덮어쓴다. HTTP는 HTTPS로 리디렉션한다. Node 포트에 외부 직접 접근을 허용하지 않는다. 캐시와 요청 본문 및 쿠키 로깅을 끈다. GET /healthz는 인증 없이 프로세스 상태만 확인한다.

## 점검과 중단

- 새 비공개 창에서 입장 전 /api/status가 401인지 확인한다. 입장 후 Claude 상태와 한영 대화를 확인한다. 실제 호출에는 비용이 든다.
- 로그인 시도는 서버 전체에서 분당 20회다. 세션은 8시간 후 또는 재시작 시 만료된다. 코드가 유출되면 교체 후 재시작한다. 긴급 중단은 컨테이너를 멈춘다.
- 일반 대화와 투표는 브라우저에 남는다. 공용 기기에서는 비공개 창을 닫는다. Claude에는 현재 메시지와 최근 문답 최대 6개 및 캐릭터 설정을 보낸다. 임시 대화는 로컬에서 처리한다.
- 429가 계속되면 서버 로그에서 busy, rate_limited, daily_limit을 구별한다. daily_limit은 볼륨 권한이나 손상도 점검한다. 안전 관련 프롬프트는 모델의 모든 응답을 보장하지 않는다.

## Railway에 배포할 경우

1. GitHub에서 검토한 브랜치를 연결하고 루트 Dockerfile을 사용한다. 시작 명령은 덮어쓰지 않는다.
2. 서비스 하나에 영구 볼륨을 /data로 연결한다. 시작 시 /data 소유자를 조정하고 Node는 일반 사용자로 실행한다.
3. HTTPS 도메인을 생성하고 BETA_ORIGIN과 위 비밀 설정을 등록한다. PORT는 플랫폼 값을 사용한다. 상태 확인 경로는 /healthz로 지정한다.
4. 배포 후 실제 도메인에서 초대와 Claude 응답을 확인한다. 403이면 프록시의 Host, Origin, X-Forwarded-Proto 전달을 확인한다. 재시작 후 세션은 만료되고 호출 횟수는 유지돼야 한다.
