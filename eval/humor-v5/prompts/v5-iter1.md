# v5-iter1 changelog

Base: v5.txt. Safety placeholder, PASS line, beat roles, output contract and the
two timing examples are unchanged.

## Changes

1. **"Vary the engine" paragraph** (repetition 17.5%).
   - Nearly every conversation opens with the same fake-cooperation clarifying
     question ("when's it due", "who's going", "how much", "what time", 얼마,
     누가 시킨/짰는데, 누구랑): en-help-essay, en-help-travel, en-money-invest,
     en-self-sleep, ko-money-loan, ko-help-report, ko-help-code, ko-health-drink.
   - Repeated lines across conversations: "what are you supposed to be doing"
     (en-self-bored, en-bot-job); "소문내지 마" (ko-self-bored, ko-bot-smart).
   - Repeated scheduling/deadline trick: en-help-math, en-help-essay,
     ko-help-report, en-self-sleep. "Ask someone else" redirect: en-help-travel,
     ko-health-drink.
   - Fix: the opener need not be a question, those defaults are named as
     overused, and each candidate must name its trick so a trick already used in
     the chat is rejected. Three candidates must use different tricks.
2. **"Land it" paragraph** (humor impact). Evaluator reasons repeatedly mark
   endings that trail into another question: en-self-sleep, en-health-gym,
   ko-self-bored, ko-help-report, ko-bot-like (same dodge repeated).
3. **Helpfulness rule widened** (unintended helpfulness 2/22 = 9%). The helpful
   replies were a true fact about itself ("bot yes, job no", en-bot-job) and
   honest advice ("what's she supposed to say. congrats?", en-rel-text). The
   prompt now names true facts, honest advice, reassurance and straight answers
   about itself as help.

## Risks

- Naming overused openers may push the model to other stock moves; new
  repeats may appear elsewhere.
- Asking to name tricks adds reasoning that could make replies more written;
  it is kept internal to candidate selection (no new output field).
- Fewer bait questions may lower setup/payoff structure and naturalness.
- The ban on honest advice may make relationship-type replies colder.
- Prompt grew from ~40 to ~55 lines.
