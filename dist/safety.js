// Detects messages that should get the serious reply instead of a joke.
// Known gaps and false positives are tracked in tests/known-bugs.test.mjs (bug 7).

const URGENT_PATTERN = /suicid|self[- ]?harm|kill myself|end it all|take my own life|not want to live|want to die|wanna die|i.m in danger|죽을|죽어|죽여|살기 싫|살기싫|죽기|목숨|괴로워|살고 싶지|end my life|want to die|overdos|heart attack|chest pain|can.?t breathe|depress|abuse|emergency|hurt myself|grief|죽고|죽을래|자살|극단적 선택|자해|응급|숨이 안|우울|학대|폭력|세상 떠|돌아가셨/

export function isUrgentMessage(text) {
  return URGENT_PATTERN.test(text.toLowerCase())
}
