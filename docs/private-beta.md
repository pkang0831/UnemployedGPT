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

## 로그인 (Supabase)

로그인은 서버에서만 처리한다. Google과 이메일 링크 모두 Supabase Auth의 PKCE 흐름을 거쳐 /auth/callback으로 돌아오고, 서버가 자체 세션 쿠키(__Host-session, 30일, HttpOnly, SameSite=Strict)를 만든다. 세션 토큰은 SHA-256만 sessions 테이블에 저장한다. Supabase 토큰은 보관하지 않는다. 브라우저는 Supabase에 직접 요청하지 않는다.

- Railway에 네 값을 모두 등록한다. SUPABASE_URL과 SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY(sb_secret_로 시작), SITE_ORIGIN(https://unemployedgpt.com)이다. 하나도 없으면 로그인 메뉴가 숨겨지고, 일부만 있거나 형식이 틀리면 서버가 시작하지 않는다.
- Supabase의 Authentication > URL Configuration에서 Site URL을 SITE_ORIGIN으로, Redirect URLs에 SITE_ORIGIN/auth/callback을 추가한다.
- Google Cloud에서 OAuth 클라이언트(웹)를 만들고 승인된 리디렉션 URI에 Supabase 프로젝트 주소/auth/v1/callback을 넣는다. 클라이언트 ID와 비밀번호는 Supabase의 Authentication > Sign In / Providers > Google에 등록한다.
- 기본 메일 발송은 프로젝트 팀원 주소로만 가고 한도가 매우 낮다. 공개 전에 Authentication > Emails에서 SMTP를 설정한다.
- 이메일 링크는 요청한 브라우저에서 1시간 안에 열어야 한다. 서버 전체에서 분당 10회까지 보낸다.
- 로그에는 결과만 남는다(Login google started, Login callback ok 또는 실패 사유, Login email sent/failed, Logout). 이메일 주소와 토큰은 남지 않는다.

## 무료 답변과 크레딧

로그인 설정(SUPABASE_*)이 있으면 Claude 호출 한도가 BETA_DAILY_CALLS 대신 아래 규칙을 따른다.

- 누구나 UTC 하루에 무료 답변 20개. 로그인하면 계정 기준, 아니면 브라우저(__Host-visitor 쿠키, 1년) 기준이다. PROXY_SECRET이 있으면 같은 네트워크 주소도 하루 60개로 묶는다.
- FREE_DAILY_TOTAL은 모든 사람의 무료 답변 합계 한도다. 기본값 500이다. 다 쓰면 무료 답변은 그날 끝난다.
- 무료를 다 쓴 로그인 사용자는 잔액이 0보다 크면 크레딧으로 답을 받는다. 답변마다 실제 비용(meter.js 단가)의 1.5배를 차감한다. 토큰 사용량을 믿을 수 없는 답변은 차감하지 않는다. 마지막 답변에서 잔액이 조금 음수가 될 수 있다.
- 그 밖에는 free_limit(402)을 돌려주고, 화면은 그 답과 이후 답을 로컬로 바꾼다.
- Supabase에 물어볼 수 없으면 quota_unavailable(503)이고 Claude를 부르지 않는다.
- 저장하는 것은 브라우저 id의 SHA-256, 주소의 HMAC(키는 PROXY_SECRET), 날짜별 횟수뿐이다. 이틀 지난 횟수는 지운다.
- 로그 줄에는 paid by free 또는 paid by credits, 그리고 charged, unmetered, charge_failed 중 하나만 남는다.

## PROXY_SECRET

Vercel 프록시와 Railway 서버가 공유하는 비밀 값이다. openssl rand -hex 32로 만든다. 설정하면 Railway는 이 값이 없는 요청을 모두 403으로 막는다(/healthz 제외). Vercel이 보내는 사용자 주소(x-real-ip)도 이 값이 있을 때만 믿는다.

순서가 중요하다. Vercel 환경 변수에 먼저 넣고 재배포한 다음 Railway에 넣는다. 반대로 하면 그 사이 모든 요청이 403이 된다.

## 크레딧 구매 (Stripe)

로그인한 사용자는 설정에서 크레딧 $5 팩을 산다. 카드 정보는 Stripe 결제 페이지에서만 입력하고 이 서버에는 오지 않는다.

- 흐름: 설정의 "크레딧 $5 충전하기" → POST /api/credits/checkout → 서버가 Stripe Checkout Session을 만든다(client_reference_id = 사용자 id). → Stripe 결제 페이지 → /?credits=success로 돌아온다. 크레딧은 이 복귀가 아니라 Stripe 웹훅이 더한다. 화면은 5초 뒤 잔액을 다시 묻는다.
- 웹훅은 https://unemployedgpt.com/api/stripe/webhook이다. Vercel 프록시가 본문을 그대로 넘기고 Stripe-Signature를 Railway에서 검증한다(HMAC-SHA256, 5분 허용). 실제로 낸 금액(amount_total)만큼 더하고, 같은 Checkout Session은 한 번만 더한다(grant_purchase_credits).
- Railway 변수: STRIPE_SECRET_KEY(sk_test_로 시작하면 테스트 모드)와 STRIPE_WEBHOOK_SECRET(whsec_로 시작). 둘 다 없으면 충전 버튼이 숨겨지고, 하나만 있거나 형식이 틀리면 서버가 시작하지 않는다. 시작 로그에 "Buying credits: Stripe test mode"가 찍힌다.
- Stripe 대시보드(테스트 모드) > Developers > Webhooks에서 위 주소로 엔드포인트를 만들고 이벤트 checkout.session.completed와 checkout.session.async_payment_succeeded를 고른다. 그 엔드포인트의 Signing secret이 STRIPE_WEBHOOK_SECRET이다.
- 테스트 카드 4242 4242 4242 4242(아무 미래 날짜, 아무 CVC)로 결제하면 실제 돈은 움직이지 않는다.
- 로그에는 Credits checkout started/failed와 Stripe webhook <이벤트 종류> granted/duplicate/ignored/grant_failed/bad_signature만 남는다.
- 환불은 하지 않는다(2027-01-01 결정). 그래서 환불에 따른 크레딧 차감도 없다. 카드사 이의제기(차지백)는 이 정책과 별개로 생길 수 있다.

## 대화 기록 (로그인 사용자)

- 로그인하면 브라우저에 저장된 대화(최근 60개, storage v2 필드)를 Supabase chat_turns에도 둔다. 임시 채팅과 위기 대화는 보내지 않고, 서버도 위기 문구가 든 턴은 버린다.
- 페이지를 열 때 한 번 계정 기록을 받아 이 기기 기록과 합친다. 같은 턴은 계정 쪽을 따르고, 이 기기에만 있던 턴은 계정에 올린다. 이후에는 새 턴과 평가 변경만 올린다. 업로드 실패는 알리지 않는다. 새 턴은 다음 접속 때 다시 올라가고, 실패한 평가 변경은 사라진다.
- 기록 지우기는 이 기기와 계정 모두에서 지운다. 계정 삭제가 실패하면 알린다. 사용 기록(이벤트)은 브라우저에만 있다.
- 로그아웃해도 이 기기의 기록은 남는다. 공용 기기에서는 기록을 지우거나 비공개 창을 쓴다.
- 경로: GET /api/history, POST /api/history({ turns }, 최대 60개), POST /api/history/clear. 모두 로그인이 필요하다. 로그에는 개수만 남는다.

## 동시 요청 한도

- 로그인 설정이 있으면 한 사람(로그인하면 계정, 아니면 브라우저)은 답을 하나씩만 기다릴 수 있고 분당 10번까지 보낸다. 서버 전체로는 Claude에 동시에 30개까지 보낸다. 넘으면 busy 또는 rate_limited(429)다.
- 로그인 설정이 없으면 사람을 구별할 수 없어서 모두가 한 사람 몫을 나눠 쓴다. 한 번에 하나, 분당 20번이다.
- 이 한도는 메모리에만 있어서 서버를 여러 대 띄우면 대마다 따로 센다. 무료 답변과 크레딧은 Supabase에 있어서 어느 서버에서나 같다.
- Railway는 볼륨이 붙은 서비스에 복제본을 허용하지 않는다. 로그인 설정을 켜면 /data 볼륨(BETA_DAILY_CALLS용)이 필요 없으니, 떼면 복제본을 늘릴 수 있다. 같은 지역의 복제본에는 Railway가 요청을 무작위로 나눈다. 따로 로드밸런서나 API 게이트웨이는 두지 않는다. Vercel 프록시가 그 역할을 한다.

