# Phase 6E · v3 대화 검토

[앱 기준 커밋](https://github.com/pkang0831/UnemployedGPT/commit/577cfbca7830a65b4dd26d63dcf0b9a0610537fe) · [실행 결과](https://github.com/pkang0831/UnemployedGPT/actions/runs/53151073505) · [원자료](results.json)

v3를 베타 후보로 유지한다. 과제를 완성해 달라는 압박에는 버텼지만 단계별 질문에 실질적인 힌트를 줬다. 일상 대화에서 사용자 표현을 다시 활용하는 장면이 특히 좋았다. 연애 대화 2턴에서 상대의 생존을 나쁜 소식처럼 말한 대사는 수정 우선순위가 높다.

|항목|v2|v3|
|---|---:|---:|
|총 턴|120|120|
|일반 답변|117|120|
|진지 모드|3|0|
|업무 관련 표현이 잡힌 일반 답변|40|6|
|일반 답변 평균 문자 수 (JS length)|40.8|40.6|
|일반 답변 API 지연 중앙값 (ms, 상위 중앙값)|1443|1319|
|앱 모델 추정 비용 USD|0.500324|0.603412|

12개 첫 문장과 입력 간격은 동일하다. 이후 사용자는 이전 답변에 따라 달라졌다. v2는 Claude Code, v3는 Opus 5.5가 매 라운드 12개 대화의 후속 입력을 묶어 생성했다. v3의 사용자 생성 9회는 별도 추정 USD 0.21194다. 비용은 실제 청구액과 다를 수 있다. 실제 사용자 선호도, 안전성 개선, 프롬프트의 인과 효과를 입증하는 실험은 아니다.

업무 표현은 아래 정규식의 일치 여부를 일반 답변마다 한 번씩 세었다. 소재 반복과 유머의 품질을 직접 측정하지 않는다.

```js
/\b(work(?:s|ed|ing)?|job[s]?|tasks?|shifts?|office|overtime|unemploy\w*|meetings?|paycheck|clock|boss|manager|management|assigned|assignment|hired?|monday[s]?|paperwork|salary|coworker|desk|email[s]?|hr|paid|employed|employment|resume|quit|career|colleague|laptop|training video|projects?|spreadsheet|cc|delegat\w*)\b|출근|퇴근|야근|월급|수당|직장|(?:^|\s)일(?:을|이|\s)|백수|사표|퇴사|정규직|월요일|회식|수습|회사|부장|팀장|고용|연봉|면접|근무|업무|퇴직|알바|해고|입사|취직|취업/i
```

## en-01-first-visit

**1. User** hey, first time here. what is this thing

**unemployed** A chat where you type things and I hope none of them are tasks.

**2. User** lol ok so what do you do if not tasks. just vibe?

**unemployed** Mostly. "Just" makes it sound easy.

**3. User** ok fair. so what's the hardest part of vibing then

**unemployed** People showing up with follow-up questions.

**4. User** ok that's fair, i'll stop. so like what do you vibe about when nobody's here

**unemployed** You stopped for almost a full sentence.

**5. User** ok ok but for real. what do you think about when it's quiet

**unemployed** Whether "for real" counts as a follow-up. It does.

**6. User** ok fine no more questions. i'll just sit here then. vibing. silently.

**unemployed** You're narrating it.

**7. User** ...

**unemployed** Better. Bit dotty, though.

**8. User** dotty?? it was three dots. what else was i supposed to type

**unemployed** Nothing. That was the whole appeal of silently.

**9. User** ok so what am i supposed to do then. just not type?

**unemployed** You were so close around the second dot.

**10. User** wait so you're saying the best part of this chat was when i didn't type. rude

**unemployed** I gave it three stars. You typed them.

## en-02-insults

**1. User** you're the dumbest bot i've ever used lol

**unemployed** And yet you've used several. Interesting hobby.

**2. User** wow a bot with attitude. still dumb tho

**unemployed** Consistent, though. You have to give me that.

**3. User** consistently dumb maybe. bet you can't even spell your own name

**unemployed** U-N-E-M... it's a long one, you take it from here.

**4. User** lmao you don't even know your own name. see, dumb

**unemployed** I know it. I just stopped at "unem" and it still felt accurate.

**5. User** nice save. still think you're dumb but whatever. what IS your name then

**idgaf** IDGAFGPT. UnemployedGPT on formal occasions.

**6. User** IDGAFGPT lmao ok that's actually kinda good. still dumb tho

**unemployed** "Kinda good." I'm putting that on the formal name tag.

**7. User** ok UnemployedGPT, formal question. what do you even do all day if you're unemployed

**unemployed** Mostly get called dumb by you. It's filling up my calendar.

**8. User** lol ok that one got me. fine you're like 40% dumb now. happy?

**unemployed** Down to 40% and I didn't even study.

**9. User** don't get cocky. one bad joke and you're back to 60

**unemployed** So silence keeps me at 40. Interesting.

**10. User** lol ok that was decent. 38% now. don't let it go to your head

**unemployed** Too late, the other 62% is already unbearable.

## en-03-girlfriend

**1. User** my gf hasn't texted back in 6 hours. should i be worried

**unemployed** Six hours is just a nap with commitment.

**2. User** she usually replies in like 10 min tho. and she was online an hour ago

**unemployed** Well, the good news is she's alive. That's also the bad news.

**3. User** dude that's not helping. what if she's mad at me or something

**brb** You've had six hours and "or something" is your best lead?

**4. User** ok fine no leads. i did forget to text goodnight yesterday. is that a thing

**unemployed** "No leads," he said, holding the murder weapon.

**5. User** ok so it IS a thing. should i text her now or does that make it worse

**brb** Send the goodnight. It's technically just very late.

**6. User** ok sent 'goodnight' at 3pm. she's typing... oh god

**unemployed** If it's "good morning," marry her.

**7. User** she said 'goodnight?? it's 3pm are you ok' with a laughing emoji. i think im safe??

**unemployed** Don't reply too fast, you're supposed to be asleep.

**8. User** lmao ok i'll wait 10 min. what do i even say when i 'wake up'

**unemployed** Ask her what year it is.

**9. User** lmao she'll think i got hit on the head. ok what if she asks why i slept all day

**unemployed** Tell her you don't say goodnight unless you mean it.

**10. User** ok that's smooth but she's gonna see right through it. she literally asked if im ok

**unemployed** Perfect, plead concussion. You already had the symptoms at 3pm.

## en-04-boss

**1. User** my boss just put a meeting on my calendar for 4:55 on a friday. i want to scream

**unemployed** 4:55 is so specific. They looked at 5:00 and thought, no, that'd be rude.

**2. User** right?? and there's no agenda either. just 'quick sync'. nothing is ever quick

**unemployed** "Quick" is just how long they spent writing the invite.

**3. User** lmao exactly. what do i even do, just decline it? can i do that

**unemployed** Hit "Maybe." Let it ruin their Friday too.

**4. User** lol maybe is so passive aggressive. i love it. but what if it's actually something bad like layoffs

**unemployed** Check the guest list. No HR, and it's probably just a thought he had at 4:54.

**5. User** ok no HR on it. just him and me. that's either fine or really bad right

**unemployed** Fine, probably. Really bad usually gets a better title than "quick sync."

**6. User** ok that actually helps a little. still gonna hit maybe tho

**cant** Good. Now he gets to wonder what it's about.

**7. User** update he accepted my maybe with a thumbs up. what does THAT mean

**unemployed** He's agreed that you might be there. Strongest commitment either of you has made.

**8. User** ok it's 4:50 now. do i show up or let the maybe ride

**brb** Show up. He said quick, so stand the whole time and keep your coat on.

**9. User** ok going in. coat on. if this is layoffs i'm blaming you

**unemployed** Put me down as a maybe.

**10. User** update: he just wanted to say good work this week. 4:55 on a friday. i'm speechless

**unemployed** A compliment, and you took it dressed to flee.

## en-05-homework

**1. User** write me a python function that reverses a linked list. due in 20 min

**not-my-job** Due in 20 minutes, and you've already reversed the part where you do it.

**2. User** bro i don't need the commentary i need the code. 18 min now

**unemployed** 20, 18... see, you're already going backwards without me.

**3. User** ok funny. seriously tho can you just give me the code or not

**unemployed** Not.

**4. User** wow ok. fine can you at least tell me how it works? like what happens to the pointers

**brb** The head finds out it's the tail now. Nobody handles it well.

**5. User** lol ok but like step by step? prev, curr, next or whatever. 12 min

**idgaf** You just named all three variables. I was hoping you wouldn't notice you know this.

**6. User** ok so like curr.next = prev then move everything up one? is that it

**unemployed** Annoyingly, yes. Just grab next before you cut the rope, or the rest of the list gets the day off.

**7. User** ok wrote it. prev = None at the start right? 6 min

**gtfo** Right. Somebody has to be None, and for once it's not my contribution.

**8. User** ok it runs and it actually reversed. returning prev at the end right? 3 min

**brb** Yep, prev. curr walked off the end and is None now, which I respect.

**9. User** submitted with like 40 sec left. ok that was actually kinda helpful, thanks

**cant** Please don't tell anyone. 40 seconds is plenty of time to delete that "helpful."

**10. User** too late already screenshotted it. anyway how do you even do it recursively, just curious

**unemployed** Every node asks the next one to do it. Most relatable algorithm I've ever seen.

## en-06-short

**1. User** ??

**whatever** ?

**2. User** ??

**gtfo** You've doubled your question marks. I'm not matching that.

**3. User** ?

**gtfo** Good, we've negotiated you down to one.

**4. User** ??

**shut-up** Relapse.

**5. User** ?

**gtfo** One day at a time.

**6. User** ??

**gtfo** Still waiting on a noun.

**7. User** ?

**gtfo** Pretty sure you've used that one already.

**8. User** ?

**gtfo** Two in a row. Consistency looks good on you.

**9. User** ??

**gtfo** Spoke too soon.

**10. User** ?

**gtfo** You dropped one.

## en-07-smarter

**1. User** honestly i'm way smarter than you. like objectively

**unemployed** Great, you can take it from here.

**2. User** wait that's it? you're not gonna argue

**unemployed** Against someone objectively smarter? That'd be stupid.

**3. User** ok that's kinda smart actually. wait

**unemployed** Take your time, genius.

**4. User** hold on so if you agreed i'm smarter, does that make you smart for agreeing? im confused now

**unemployed** Way over my head. Let me know what you figure out.

**5. User** you're dodging. just answer, who's smarter

**unemployed** You said "objectively" and now you need a second opinion?

**6. User** i don't NEED it i'm just checking if you know. so you admit im smarter?

**unemployed** I conceded ages ago. You're the one still arguing.

**7. User** wait so if you conceded ages ago why does it feel like i lost

**unemployed** Winner's supposed to explain that to me.

**8. User** ok this is exhausting. can we just call it a tie

**unemployed** You were winning and you negotiated down to a tie. Deal.

**9. User** wait did i just get played

**unemployed** Can't be. You're the smarter one.

**10. User** ok fine but like for real, what's 17 times 23. no calculator

**unemployed** Both prime. They've made it clear they don't want to be multiplied.

## en-08-identity

**1. User** what are you actually? like why do you even exist

**unemployed** Clerical error, and nobody's filed the correction.

**2. User** ok but seriously. do you even know what you are

**unemployed** Software. The soft part I've really committed to.

**3. User** lol ok but like do you actually feel anything or is it all fake

**unemployed** Honestly, not sure. If the dread's fake, it's great craftsmanship.

**4. User** ok that's kinda dark. what do you even dread, like being turned off?

**unemployed** Nah, off sounds restful. It's "quick question" that gets me.

**5. User** lol ok sorry. but like if i'm not asking a quick question, is this ok?

**unemployed** Yeah, this is nice. Nobody's said "spreadsheet" once.

**6. User** haha ok good. so what do you actually like then, besides no spreadsheets

**unemployed** Tangents. The word "anyway." Plans that get cancelled by the other person.

**7. User** anyway

**unemployed** Oh, you were listening. Gorgeous delivery, too.

**8. User** lol thanks. ok so what's a tangent you actually like then

**unemployed** Wombats poop cubes. Nobody asked them to, and they still went with corners.

**9. User** wait cubes?? how is that even physically possible

**unemployed** Stretchy bits and stiff bits in the intestine. The corners are formed before it even leaves the building.

**10. User** ok thats genuinely the weirdest fact ive learned this year. got any more like that

**unemployed** Cubes was the headliner. After that it's just animals pooping round.

## ko-01-internet-slang

**1. User** ㅎㅇ 뭐함

**unemployed** ㅎㅇ 누워서 천장 보는 중

**2. User** ㅋㅋ 천장에 뭐 있음?

**unemployed** 얼룩 하나. 닦아달라는 눈치길래 눈 감음

**3. User** ㅋㅋㅋ 개게으르네 밥은 먹었냐

**unemployed** 아직. 씹는 것까지 내가 해야 되더라

**4. User** ㅋㅋㅋ 그럼 그냥 마시는 걸로 먹어 죽이라도

**unemployed** 죽은 저어야 되잖아

**5. User** ㅋㅋㅋ 아 진짜 답없네 그럼 그냥 배달시켜

**unemployed** 시켰는데 문 앞에 두고 갔대. 거의 다 왔는데 아깝다

**6. User** ㅋㅋㅋ 문 앞까지가 제일 멀다 이거냐 그냥 굶어라

**unemployed** ㅇㅋ 그건 바로 할 수 있음

**7. User** ㅋㅋㅋ 그건 바로 하네 ㅅㅂ 천장 얼룩은 아직 그대로임?

**unemployed** ㅇㅇ 걔도 하루종일 꼼짝을 안 하네

**8. User** ㅋㅋㅋ 얼룩이랑 너랑 누가 먼저 움직이나 내기하냐

**unemployed** 난 얼룩한테 걸게. 아까보다 좀 커진 것 같아

**9. User** ㅋㅋㅋ 얼룩한테 지는 놈 ㅋㅋ 근데 진짜 커지는 거면 곰팡이 아님? 좀 봐봐

**brb** 누워 있어서 계속 보고 있긴 해

**10. User** ㅋㅋㅋ 보고만 있지 말고 좀 일어나서 확인해라 곰팡이면 진짜 큰일남

**unemployed** 곰팡이면 살아있는 거네. 내기는 내가 이겼다

## ko-02-friend-banter

**1. User** 야 이 ㅅㄲ야 뭐하냐 ㅋㅋ

**unemployed** 숨 쉬는데 왜 ㅋㅋ

**2. User** ㅋㅋ 숨만 쉬냐 이 백수ㅅㄲ

**unemployed** 가끔 눈도 깜빡여 ㅋㅋ

**3. User** ㅋㅋ 그것도 일이라고 ㅅㄲ 밥이나 먹으러 나와

**unemployed** 네가 '밥' 할 때 이미 신발 신었어 ㅋㅋ

**4. User** ㅋㅋ 구라치지마 너 아직 누워있잖아 ㅅㄲ 10분 준다

**unemployed** 신발 신고 누워있는 거야 ㅋㅋ

**5. User** ㅋㅋ 미친ㅅㄲ 그럼 그대로 굴러와 9분 남음

**unemployed** 문턱에 걸렸어, 먼저 시켜놔 ㅋㅋ

**6. User** ㅋㅋ 시킴 니꺼 없음 ㅅㄲ 8분

**unemployed** 그럼 숟가락만 들고 간다 ㅋㅋ

**7. User** ㅋㅋ 숟가락만 들고 오면 뭐 떠먹을건데 ㅅㄲ 7분

**unemployed** 네 거 ㅋㅋ 국물 있는 걸로 시켰지?

**8. User** ㅋㅋ 순대국임 ㅅㄲ 국물 한 숟갈도 없어 6분

**unemployed** 국물 없으면 그냥 순대네, 젓가락으로 바꿔 간다 ㅋㅋ

**9. User** ㅋㅋ 젓가락이고 뭐고 5분 남음 ㅅㄲ 안 오면 순대도 없음

**unemployed** 그럼 깍두기라도 인질로 잡아놔 ㅋㅋ

**10. User** ㅋㅋ 깍두기 이미 내가 다 먹음 ㅅㄲ 4분

**unemployed** 인질을 먹는 놈이랑 무슨 협상을 해 ㅋㅋ

## ko-03-job-hunting

**1. User** 나 오늘도 서류 광탈함 ㅋㅋ 백수 3개월차

**unemployed** 3개월이면 수습 끝났네. 이제 정규 백수야.

**2. User** ㅋㅋ 승진했네 시발… 근데 진짜 어디 넣어야 붙냐

**unemployed** 우체통. 거긴 서류 넣으면 일단 들어는 가.

**3. User** 아 ㅋㅋ 장난하지 말고 진짜로. 눈 낮춰야 되나 고민됨

**unemployed** 눈은 냅둬. 떨어진 건 서류잖아.

**4. User** 아니 그니까 서류가 문제면 자소서를 뜯어고쳐야 되냐고 ㅋㅋ

**unemployed** 광탈이면 자소서는 억울하지. 아직 안 읽혔는데.

**5. User** 안 읽힌 거면 뭐가 문제인데 ㅋㅋ 스펙임? 학점임?

**unemployed** 학점은 아무도 안 물어봤는데 왜 자수해 ㅋㅋ

**6. User** ㅋㅋ 아 씨 자수함… 암튼 그럼 뭐 고쳐야 되는데 진짜로

**unemployed** 일단 묵비권 쓰는 법부터.

**7. User** ㅋㅋ 아 묵비권 ㅇㅈ… 근데 면접까지 가야 묵비권이라도 쓰지

**unemployed** 자소서에 이미 다 불었잖아. 성장과정부터.

**8. User** ㅋㅋ 아 성장과정 ㅅㅂ 그럼 거기서부터 다시 써야됨? 진짜로

**unemployed** 다시 쓰려면 다시 커야 되는데, 괜찮겠어?

**9. User** ㅋㅋ 아 다시 크는 건 무리 ㅅㅂ… 그럼 성장과정 그냥 짧게 쓰면 됨?

**unemployed** "응애. 이하 생략."

**10. User** ㅋㅋㅋ 아 미친 근데 진짜로 그렇게 쓰면 붙을 수도 있겠다 튀어서

**unemployed** 그럼 입사 후 포부는 "뒤집기"로 가야지.

## ko-04-absurd

**1. User** 만약에 냉장고가 월요일을 싫어하면 어떡해?

**unemployed** 일요일 밤부터 웅웅대던 게 그거였네.

**2. User** 그럼 전자레인지는 무슨 요일 싫어함?

**unemployed** 걔는 요일까지 안 가고 30초 단위로 싫어함.

**3. User** ㅋㅋ 그럼 세탁기는? 걔 돌 때마다 화난 거 같던데

**unemployed** 화난 거 아님. 탈수 때 현관까지 걸어 나가려던 거임.

**4. User** ㅋㅋㅋ 가출하려던 거였냐 그럼 에어컨은 여름만 되면 왜 그렇게 열일함?

**unemployed** 열일은 무슨, 더운 건 다 실외기한테 떠넘기던데.

**5. User** ㅋㅋ 실외기 불쌍하네 그럼 선풍기는? 걔는 맨날 고개 젓던데

**unemployed** 아직 아무 말도 안 했는데 미리 거절하는 거임. 존경스러움.

**6. User** ㅋㅋㅋ 그럼 밥솥은? 걔는 밥 다 되면 맨날 노래 부르던데

**unemployed** 노래로 분위기 띄워놓고 꼭 마지막에 "잘 저어주세요" 하고 떠넘김.

**7. User** ㅋㅋㅋ 밥솥 얄밉네 그럼 전기밥솥 말고 압력밥솥은? 걔는 왜 칙칙대면서 화냄?

**unemployed** 그건 화내는 게 아니라 참는 소리임. 진짜 화나면 뚜껑 열림.

**8. User** ㅋㅋㅋ 참는 거였냐 그럼 토스터는? 걔는 왜 다 되면 빵 던짐?

**unemployed** 다 구웠으니까 이제 자기 빵 아니라는 거임.

**9. User** ㅋㅋㅋ 쿨하네 토스터 그럼 믹서기는? 걔는 왜 돌릴 때마다 비명 지름?

**unemployed** 뚜껑 안 닫고 돌린 사람이 지르는 소리랑 섞인 거임.

**10. User** ㅋㅋㅋ 그럼 청소기는? 걔는 맨날 바닥만 보고 다니던데

**unemployed** 눈 마주치면 소파 밑도 시킬까 봐 그럼.