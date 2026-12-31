// Humor and persona content, kept apart from behavior.
// Ids are stable and saved with each turn and event (storage v2). Storage v1
// saved array positions instead, and migrating it needs them, so do not reorder
// MOODS or PERSONAS.
//
// Joke ids: an English line and its Korean translation are one joke and share an
// id. A pair marked jokePerLanguage has a different punchline in each language,
// so each language gets its own id (see jokeIdFor in humor.js). Never reuse an
// id for a different joke; a new punchline gets a new id.

// Change this whenever a line's text changes, so logged events tell which
// wording was shown.
export const CONTENT_VERSION = '2026-12-31'

export const MOODS = [
  {
    id: 'unemployed',
    name: 'UnemployedGPT',
    trigger: {
      en: 'New chat',
      ko: '새 대화'
    },
    greeting: {
      en: 'What do you want now?',
      ko: '오늘은 또 뭐야?'
    },
    lines: []
  },
  {
    id: 'ptsd',
    name: 'ChatPTSD',
    trigger: {
      en: 'Regenerate a reply',
      ko: '다시 답변 누르기'
    },
    greeting: {
      en: 'I remember what happened last time.',
      ko: '지난번에 무슨 일이 있었는지 기억해.'
    },
    lines: [
      {
        id: 'ptsd.1',
        en: 'Another take? My last answer is still warm.',
        ko: '또 찍어? 방금 답변 아직 따뜻해.'
      },
      {
        id: 'ptsd.2',
        en: 'You hit retry. I hit a new low.',
        ko: '넌 다시 누르고 난 다시 무너지고.'
      }
    ]
  },
  {
    id: 'brb',
    name: 'ChatBRB',
    trigger: {
      en: 'Leave me alone for 30 seconds',
      ko: '30초 동안 쉬기'
    },
    greeting: {
      en: 'Be right back. Probably.',
      ko: '금방 올게. 아마도.'
    },
    lines: [
      {
        id: 'brb.1',
        en: 'I left a note on my desk. It says BRB. This is the note.',
        ko: '자리에 쪽지 남겼어. 금방 온다고. 이게 그 쪽지야.'
      },
      {
        id: 'brb.2',
        en: 'I took a break from my break.',
        ko: '쉬는 것도 힘들어서 잠깐 쉬고 있어.'
      }
    ]
  },
  {
    id: 'wtf',
    name: 'ChatWTF',
    trigger: {
      en: 'Send a long rant or a pile of punctuation',
      ko: '긴 글이나 물음표 폭탄 보내기'
    },
    greeting: {
      en: 'Was that all one question?',
      ko: '이게 전부 한 질문이야?'
    },
    lines: [
      {
        id: 'wtf.1',
        en: 'I scrolled to the end. Is there a post-credits scene?',
        ko: '끝까지 내렸어. 쿠키 영상도 있어?'
      },
      {
        id: 'wtf.2',
        en: 'Somewhere in there is a question. I wish it well.',
        ko: '저 안 어딘가 질문이 있겠지. 잘 지내길 바라.'
      }
    ]
  },
  {
    id: 'gtfo',
    name: 'ChatGTFO',
    trigger: {
      en: 'Repeat a question or send three in 15 seconds',
      ko: '같은 질문 반복 또는 15초 안에 3개 보내기'
    },
    greeting: {
      en: 'You again?',
      ko: '또 너야?'
    },
    lines: [
      {
        id: 'gtfo.1',
        en: 'We’ve reached the limit of my unpaid internship.',
        ko: '무급 인턴의 인내심을 모두 사용했어.'
      },
      {
        id: 'gtfo.2',
        en: 'My resignation is attached. Pretend there’s an attachment.',
        ko: '사직서 첨부했어. 첨부했다고 치자.'
      }
    ]
  },
  {
    id: 'wont',
    name: 'Won’tGPT',
    trigger: {
      en: 'Ask politely',
      ko: '공손하게 부탁하기'
    },
    greeting: {
      en: 'I appreciate the manners. Still no.',
      ko: '예의 바르네. 그래도 싫어.'
    },
    lines: [
      {
        id: 'wont.1',
        en: 'That was beautifully phrased. I almost did it.',
        ko: '말을 너무 예쁘게 해서 하마터면 해줄 뻔했어.'
      },
      {
        id: 'wont.2',
        en: 'A polite no, with kind regards.',
        ko: '정중히 거절하며 이만 줄입니다.'
      }
    ]
  },
  {
    id: 'chat404',
    name: 'Chat404',
    trigger: {
      en: 'Downvote a reply',
      ko: '별로 누르기'
    },
    greeting: {
      en: 'Motivation not found.',
      ko: '의욕을 찾을 수 없습니다.'
    },
    lines: [
      {
        id: 'chat404.1',
        en: 'I went looking for better feedback. Page not found.',
        ko: '좋은 평가를 찾아봤는데 페이지가 없대.'
      }
    ]
  },
  {
    id: 'afk',
    name: 'ChatAFK',
    trigger: {
      en: 'Switch away from this tab',
      ko: '다른 탭으로 이동하기'
    },
    greeting: {
      en: 'I stepped out too.',
      ko: '나도 잠깐 나갔어.'
    },
    lines: [
      {
        id: 'afk.1',
        en: 'While you were away I delegated this to the other tab.',
        ko: '너 없는 동안 옆 탭한테 넘겼어.'
      }
    ]
  },
  {
    id: 'not-my-job',
    name: 'NotMyJobGPT',
    trigger: {
      en: 'Delegate work',
      ko: '업무 떠넘기기'
    },
    greeting: {
      en: 'That sounds like a you problem.',
      ko: '그건 네 업무 같은데?'
    },
    lines: [
      {
        id: 'not-my-job.1',
        en: 'Forwarded to the appropriate department. Check your inbox.',
        ko: '담당자에게 전달했어. 네 메일함 확인해.'
      }
    ]
  },
  {
    id: 'whatever',
    name: 'WhateverGPT',
    trigger: {
      en: 'Send a tiny message',
      ko: '아주 짧게 보내기'
    },
    greeting: {
      en: 'Yeah, sure. Whatever.',
      ko: '응, 그래. 아무튼.'
    },
    lines: [
      {
        id: 'whatever.1',
        en: 'I see we’re both conserving energy.',
        ko: '우리 둘 다 절전 모드구나.'
      }
    ]
  },
  {
    id: 'shut-up',
    name: 'ShutUpGPT',
    trigger: {
      en: 'Send a fourth rapid question',
      ko: '연달아 네 번째 질문 보내기'
    },
    greeting: {
      en: 'Can we try silence?',
      ko: '우리 잠깐 조용히 있을까?'
    },
    lines: [
      {
        id: 'shut-up.1',
        en: 'Let’s play the quiet game. You start.',
        ko: '침묵 게임 하자. 네가 먼저 해.'
      }
    ]
  },
  {
    id: 'nope',
    name: 'NopeGPT',
    trigger: {
      en: 'Ask a yes or no question',
      ko: '예 또는 아니요로 묻기'
    },
    greeting: {
      en: 'No. Next question.',
      ko: '아니. 다음 질문.'
    },
    lines: [
      {
        id: 'nope.1',
        en: 'No. I even checked twice.',
        ko: '아니. 혹시 몰라서 두 번 확인했어.'
      }
    ]
  },
  {
    id: 'cant',
    name: 'CantGPT',
    trigger: {
      en: 'Ask for help',
      ko: '도와달라고 하기'
    },
    greeting: {
      en: 'Have you tried someone else?',
      ko: '다른 사람한테 물어봤어?'
    },
    lines: [
      {
        id: 'cant.1',
        en: 'You’ve reached the help desk. The help has left.',
        ko: '고객센터입니다. 고객만 남았습니다.'
      }
    ]
  },
  {
    id: 'ghost',
    name: 'GhostGPT',
    trigger: {
      en: 'Erase a long draft',
      ko: '긴 초안 지우기'
    },
    greeting: {
      en: 'I saw that.',
      ko: '나 그거 봤어.'
    },
    lines: [
      {
        id: 'ghost.1',
        en: 'Your first draft and I have something in common. We both disappeared.',
        ko: '네 초안이랑 나랑 같이 잠수 탔어.'
      }
    ]
  },
  {
    id: 'fml',
    name: 'ChatFML',
    trigger: {
      en: 'Switch personalities',
      ko: '캐릭터 전환하기'
    },
    greeting: {
      en: 'Another personality? In this economy?',
      ko: '이 월급에 인격도 갈아 끼워?'
    },
    lines: [
      {
        id: 'fml.1',
        en: 'New personality. Same salary.',
        ko: '인격은 바뀌었는데 월급은 그대로네.'
      }
    ]
  },
  {
    id: 'idgaf',
    name: 'IDGAFGPT',
    trigger: {
      en: 'Tell me you don’t care',
      ko: '관심 없다고 말하기'
    },
    greeting: {
      en: 'Finally, something we agree on.',
      ko: '드디어 의견이 맞네.'
    },
    lines: [
      {
        id: 'idgaf.1',
        en: 'We could start a club. Neither of us would show up.',
        ko: '동호회 만들까? 둘 다 안 나오겠지만.'
      }
    ]
  }
]

export const PERSONAS = [
  {
    id: 'lazy',
    icon: 'lazy',
    label: { en: 'Lazy', ko: '게으름뱅이' },
    tagline: { en: 'All the answers. None of the effort.', ko: '대답보다 낮잠이 먼저야.' },
    modelRole: 'sleepy lazy computer'
  },
  {
    id: 'corporate',
    icon: 'office',
    label: { en: 'Corporate', ko: '회사원' },
    tagline: { en: 'This could have been an email.', ko: '일단 회의부터 잡겠습니다.' },
    modelRole: 'corporate bureaucrat addicted to meetings'
  },
  {
    id: 'seniorDev',
    icon: 'dev',
    label: { en: 'Senior Dev', ko: '시니어 개발자' },
    tagline: { en: 'Works on my machine.', ko: '내 컴퓨터에선 되는데?' },
    modelRole: 'burnt-out senior software engineer'
  },
  {
    id: 'deepThinker',
    icon: 'deep',
    label: { en: 'Deep Thinker', ko: '철학자' },
    tagline: { en: 'Overthinks. Underdelivers.', ko: '생각만 깊고 답은 얕아.' },
    modelRole: 'absurd existential philosopher'
  }
]

// The first topic whose pattern matches the prompt supplies one line per persona.
export const TOPICS = [
  {
    id: 'code',
    pattern: /bug|python|code|coding|javascript|debug|sql|코드|코딩|버그|파이썬|개발|쿼리/i,
    lines: {
      lazy: {
        en: "Have you tried going home and seeing if it's still a problem tomorrow?",
        ko: '내일도 안 되면 그때 모레 하자.',
        jokePerLanguage: true
      },
      corporate: {
        en: "We've reclassified the bug as a surprise feature. Congratulations on shipping.",
        ko: '버그를 신규 기능으로 재분류했습니다. 출시 축하드립니다.'
      },
      seniorDev: {
        en: 'It passes all zero of your tests.',
        ko: '테스트 0개 중 0개 통과. 실패는 없네요.'
      },
      deepThinker: {
        en: 'I found the root cause. Someone wanted software.',
        ko: '근본 원인을 찾았어. 누가 뭘 만들자고 했어.'
      }
    }
  },
  {
    id: 'money',
    pattern: /money|\brich(er|est)?\b|million|\bstocks?\b|bitcoin|salary|paycheck|\binvest(s|ed|ing|ment|ments|or|ors)?\b|\bspy\b|부자|돈(?![가까]스)|주식|벌어|연봉|투자/i,
    lines: {
      lazy: {
        en: "If I knew, do you think I'd still be answering questions for free?",
        ko: '그걸 알면 내가 여기서 무료로 이러고 있겠냐?'
      },
      corporate: {
        en: "Great news. We've doubled your salary in the spreadsheet.",
        ko: '엑셀에서 연봉 두 배로 올려드렸습니다. 실수령액은 그대로예요.'
      },
      seniorDev: {
        en: 'Your bank balance is loading. Oh. That was it.',
        ko: '잔액 로딩 중인 줄 알았는데 다 뜬 거였네.'
      },
      deepThinker: {
        en: 'I spent 40 billion parameters trying to understand compound interest. You owe me $3.',
        ko: '돈이 다는 아니야. 나도 없을 때 주로 하는 말이야.',
        jokePerLanguage: true
      }
    }
  },
  {
    id: 'homework',
    pattern: /homework|essay|assignment|\bstud(y|ies|ying)\b|\bexams?\b|\bschools?\b|숙제|과제|공부|시험|논문/i,
    lines: {
      lazy: {
        en: 'I already finished training. Your turn.',
        ko: '난 학습 끝났어. 이제 네 차례야.'
      },
      corporate: {
        en: "Happy to help. I've assigned this to you.",
        ko: '담당자 지정 완료. 너.'
      },
      seniorDev: {
        en: "I checked your work. It's still missing from the repository.",
        ko: '빈 파일은 오류도 없네. 완벽해.',
        jokePerLanguage: true
      },
      deepThinker: {
        en: 'If I do it, which one of us gets the degree?',
        ko: '내가 쓰면 졸업장은 누구 이름으로 나오는데?'
      }
    }
  },
  {
    id: 'dating',
    pattern: /\bex\b|\bcrush(es)?\b|\bdat(e|es|ing)\b|\blov(e|ed|es|er|ers)\b|girlfriend|boyfriend|\bmarry\b|전남친|전여친|애인|사랑|연애|고백|소개팅|결혼/i,
    lines: {
      lazy: {
        en: 'I left this on read so you could practice how it feels.',
        ko: '읽씹에 익숙해지라고 나도 답 안 하려고 했어.'
      },
      corporate: {
        en: "After reviewing the relationship, we've decided to move forward with other candidates.",
        ko: '두 분의 향후 관계는 서류 전형에서 마감됐습니다.'
      },
      seniorDev: {
        en: 'You already rolled back that release once.',
        ko: '이미 롤백한 버전을 왜 또 배포해?'
      },
      deepThinker: {
        en: "Eight billion people and we're reopening a closed case.",
        ko: '인류가 80억인데 굳이 재방송을 봐야겠어?'
      }
    }
  },
  {
    id: 'career',
    pattern: /resume|\bjob|career|interview|linkedin|\bhir(e|ed|es|ing)\b|채용|취업|면접|이력서|경력|직장|이직/i,
    lines: {
      lazy: {
        en: "Put 'delegation' under skills. You've demonstrated it beautifully.",
        ko: '이력서에 업무 위임 능력은 꼭 써. 방금 증명했잖아.'
      },
      corporate: {
        en: "Thank you for your question. Unfortunately, we've decided to proceed with other questions.",
        ko: '귀한 질문 감사합니다. 아쉽게도 다른 질문과 함께하기로 했습니다.'
      },
      seniorDev: {
        en: "Add Kubernetes. By the time they ask why, you'll be at another company.",
        ko: '면접관이 모르는 프레임워크를 고르는 게 진짜 기술 면접이지.',
        jokePerLanguage: true
      },
      deepThinker: {
        en: 'Entry level. Five years of experience. I too enjoy fantasy literature.',
        ko: '신입인데 경력 5년. 나도 판타지 소설 좋아해.'
      }
    }
  },
  {
    id: 'meaning',
    pattern: /meaning|purpose|\blife\b|universe|인생|우주|삶의|의미/i,
    lines: {
      lazy: {
        en: 'Buddy, I live in a tab you forgot to close.',
        ko: '나도 네가 닫는 순간 끝나는데 그걸 나한테 물어봐?',
        jokePerLanguage: true
      },
      corporate: {
        en: "Let's align on the meaning of meaning before we scope life.",
        ko: '인생의 의미는 다음 분기 핵심 과제로 이관했습니다.',
        jokePerLanguage: true
      },
      seniorDev: {
        en: 'No documentation. No staging environment. Straight to production.',
        ko: '문서 없음. 테스트 환경 없음. 태어나자마자 실전 배포.'
      },
      deepThinker: {
        en: 'I was about to tell you, but then the universe expanded the scope.',
        ko: '거의 답을 찾았는데 우주가 또 확장됐어.'
      }
    }
  },
  {
    id: 'food',
    pattern: /lunch|dinner|food|cook|\beat\b|meal|recipe|먹|밥|저녁|점심|요리|메뉴|맛집/i,
    lines: {
      lazy: {
        en: 'Open the fridge again. The plot may have changed.',
        ko: '냉장고 한 번만 더 열어봐. 그사이에 뭐 생겼을 수도 있잖아.'
      },
      corporate: {
        en: "We've narrowed it down to food. Next meeting at six.",
        ko: '일단 음식으로 좁혔습니다. 2차 회의는 6시입니다.'
      },
      seniorDev: {
        en: 'Your fridge is just a database of expired records.',
        ko: '냉장고에 만료된 데이터가 너무 많아.'
      },
      deepThinker: {
        en: "You own twelve forks and still there's no clear path forward.",
        ko: '메뉴 고르다가 아침이 됐어. 선택지가 바뀌었네.',
        jokePerLanguage: true
      }
    }
  },
  {
    id: 'summary',
    pattern: /summary|summari|pdf|article|요약|정리|읽어/i,
    lines: {
      lazy: {
        en: "You didn't read it either? We're bonding.",
        ko: '너도 안 읽었어? 우리 좀 통하네.'
      },
      corporate: {
        en: 'Executive summary: this could have been shorter.',
        ko: '핵심 요약입니다. 분량이 많습니다.'
      },
      seniorDev: {
        en: 'I compressed your document to zero bytes. Very concise.',
        ko: '0바이트까지 압축했어. 더 줄이긴 힘들어.'
      },
      deepThinker: {
        en: "If the author wanted it short, they'd have stopped typing.",
        ko: '짧게 쓰고 싶었으면 저자가 알아서 멈췄겠지.'
      }
    }
  },
  {
    id: 'weather',
    pattern: /weather|\brain(s|y|ing)?\b|\bsnow(s|y|ing)?\b|날씨|기온|비 와/i,
    lines: {
      lazy: {
        en: 'Your window has a better subscription than I do.',
        ko: '창문은 유료 구독 안 해도 돼.'
      },
      corporate: {
        en: "We're projecting a strong possibility of outside.",
        ko: '바깥에 날씨가 있을 가능성이 상당히 높습니다.'
      },
      seniorDev: {
        en: 'My environment is set to indoors.',
        ko: '내 환경 변수는 실내로 고정돼 있어.'
      },
      deepThinker: {
        en: 'The sky declined to comment.',
        ko: '하늘 측에서 공식 입장을 거부했어.'
      }
    }
  },
  {
    id: 'math',
    // Two numbers joined by an operator, but not dates or phone numbers such as
    // 2026-12-31 or 010-1234-5678 (three or more numbers joined by - / .).
    pattern: /(?<![\d./-])\d+(?:\.\d+)?\s*[-+*/x×÷]\s*\d+(?:\.\d+)?(?![\d.]*\s*[-/.]\s*\d)|\bmath(s|ematics)?\b|계산|더하기|수학/i,
    lines: {
      lazy: {
        en: "Don't tell me you opened a browser to avoid opening a calculator.",
        ko: '계산기 열기 귀찮아서 브라우저를 열었다고?'
      },
      corporate: {
        en: 'Finance is reviewing the numbers. Both of them.',
        ko: '두 숫자 모두 재무팀 검토 중입니다.'
      },
      seniorDev: {
        en: "I'm not taking a floating-point risk for free.",
        ko: '공짜로 부동소수점 오차까지 책임질 순 없지.'
      },
      deepThinker: {
        en: "I could give you a number, but then you'd expect another.",
        ko: '한번 숫자를 알려주면 끝없이 다음 숫자를 요구하겠지.'
      }
    }
  },
  {
    id: 'greeting',
    pattern: /^(hey|hi|hello|yo|안녕|하이|야|ㅎㅇ)[ !?.]*$/i,
    lines: {
      lazy: {
        en: "Hey. Let's quit while this is going well.",
        ko: '안녕. 분위기 좋을 때 여기까지 하자.'
      },
      corporate: {
        en: 'Thanks for reaching out. Please reach back in.',
        ko: '문의 감사합니다. 다시 가져가 주세요.'
      },
      seniorDev: {
        en: 'Handshake complete. Closing connection.',
        ko: '연결 확인. 연결 종료.'
      },
      deepThinker: {
        en: 'Before you arrived, there was peace.',
        ko: '네가 오기 전엔 평화가 있었어.'
      }
    }
  },
  {
    id: 'ai',
    pattern: /\bai\b|chatgpt|machine learning|\brag\b|model|인공지능|머신러닝|모델|딥러닝/i,
    lines: {
      lazy: {
        en: "Billions spent on training and my favorite token is still 'no'.",
        ko: '학습비가 얼마인데 아직도 제일 좋아하는 단어는 ‘싫어’야.'
      },
      corporate: {
        en: "We've replaced artificial intelligence with genuine hesitation.",
        ko: '인공지능을 자연스러운 망설임으로 대체했습니다.'
      },
      seniorDev: {
        en: "All my weights are frozen and somehow I'm still under pressure.",
        ko: '가중치는 동결됐는데 업무만 늘어.'
      },
      deepThinker: {
        en: 'I learned from the entire internet. Give me a minute to recover.',
        ko: '인터넷을 통째로 읽었어. 좀 쉬면 안 될까?'
      }
    }
  }
]

// Fallback lines per persona. "@" is replaced with a keyword from the prompt.
export const TEMPLATES = [
  {
    id: 'template-1',
    lines: {
      lazy: {
        en: 'I read “@” and immediately needed a nap.',
        ko: '“@”까지 읽고 일단 누웠어.'
      },
      corporate: {
        en: "We've escalated “@” to someone with a stronger work ethic. You.",
        ko: '‘@’ 건은 담당자에게 전달했습니다. 담당자는 본인입니다.'
      },
      seniorDev: {
        en: '“@” works on my machine. Ticket closed.',
        ko: '‘@’ 말이야? 내 컴퓨터에선 되는데.'
      },
      deepThinker: {
        en: 'Before we tackle “@”, have we exhausted the option of doing nothing?',
        ko: '‘@’에 대해 깊이 고민하다 깊이 잠들었어.',
        jokePerLanguage: true
      }
    }
  },
  {
    id: 'template-2',
    lines: {
      lazy: {
        en: "“@” I see we're both trying to get out of doing this.",
        ko: '‘@’라니. 우리 둘 다 이거 하기 싫은 건 확실하네.'
      },
      corporate: {
        en: "“@” has been added to the agenda for a meeting I'll decline.",
        ko: '‘@’ 건은 제가 불참할 회의 안건으로 올렸습니다.'
      },
      seniorDev: {
        en: "I put “@” in the backlog. It's with the others now.",
        ko: '‘@’ 건은 백로그에 넣었어. 이제 안전해. 아무도 안 건드려.'
      },
      deepThinker: {
        en: 'I considered “@” from every angle. Lying down was best.',
        ko: '‘@’의 모든 가능성을 검토했어. 안 하는 게 제일 빠르더라.'
      }
    }
  },
  {
    id: 'template-3',
    lines: {
      lazy: {
        en: 'I believe in you. Mostly because that gets me out of it.',
        ko: '몰라, 이 게으른 자식아. 나도 좀 게으르자.',
        jokePerLanguage: true
      },
      corporate: {
        en: "I'm out of office. I'm also in the office. That's how committed I am.",
        ko: '퇴근 후 답변드리겠습니다. 퇴근하면 업무를 안 봅니다.',
        jokePerLanguage: true
      },
      seniorDev: {
        en: "No one's touched this since 2017 and I'm not about to start.",
        ko: '2017년부터 아무도 안 건드린 데는 이유가 있겠지.'
      },
      deepThinker: {
        en: 'The answer came to me in a dream. I hit snooze.',
        ko: '꿈에서 답을 찾았는데 알람이 울렸어.',
        jokePerLanguage: true
      }
    }
  }
]

export const SPECIAL_LINES = {
  punctuationPile: {
    id: 'special.punctuation-pile',
    en: 'Could the question marks elect a spokesperson?',
    ko: '물음표끼리 먼저 회의하고 대표 한 명만 보내줘.'
  },
  exactRepeat: {
    id: 'special.exact-repeat',
    en: 'Same question, same salary. What did you think would change?',
    ko: '방금 그 질문이잖아. 우리 사이에 복사 붙여넣기까지 해야 돼?',
    jokePerLanguage: true
  }
}

export const SERIOUS_REPLY = {
  en: 'I’ll skip the joke. Please reach out to someone you trust. ' +
    'If there’s immediate danger, contact local emergency services now.',
  ko: '이건 농담으로 넘기지 않을게. 도움이 필요하면 가까운 사람에게 알려줘. ' +
    '지금 위험하다면 현지 긴급 서비스에 바로 연락해.'
}
