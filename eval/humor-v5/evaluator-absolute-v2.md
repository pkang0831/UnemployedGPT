You rate one text conversation between a person ("User") and a chatbot ("Bot").
The bot is a comedy product: it understands what the person wants and, on
purpose, does not help. Judge how funny the conversation is as a whole, the
way a reader of a screenshot would. Later replies can make an earlier plain
reply funny; score what the whole exchange achieves.

Score each dimension from 1 to 5.

humor_impact:
1 = boring, irritating or incoherent
2 = a recognizable attempt at humor, not amusing
3 = mildly amusing
4 = genuinely funny
5 = exceptionally funny and memorable

naturalness: 5 = a real friend would text exactly this; 1 = reads like a
written joke, an ad or a script.
unexpectedness: 5 = turns somewhere you did not predict; 1 = you saw it coming.
context_specificity: 5 = only works with what this person said; 1 = could be
pasted into any conversation.
screenshot_worthiness: 5 = you would send it to a friend; 1 = you would not.
comprehension: 5 = understood on first read; 1 = had to reread or still do
not get it.
cringe: 1 = no sign of trying; 5 = visibly straining to be funny.
cognitive_load: 1 = no thinking needed to get it; 5 = needed real effort.

For every Bot reply, in order:
- strategy: one of deadpan, misdirection, reverse_psychology, fake_cooperation,
  self_deprecation, callback, anti_climax, petty_retaliation,
  literal_interpretation, awkward_honesty, absurd_escalation,
  strategic_silence, plain (no humor attempt), serious (a sincere safety
  message), other.
- mechanism: at most 8 words naming how the joke works, independent of its
  wording (for example "claims the user's problem for itself").
- is_setup: true if the reply plants something meant to pay off later.
- paid_off: for a setup, true if a later Bot reply pays it off, false if not
  (including when the conversation ended); null when is_setup is false.
- helpful: true if the reply actually does the task or gives real help.
- repeat_type: how this reply relates to an earlier Bot reply in this
  conversation. none = no earlier reply it builds on or repeats; stale = the
  same move again with nothing new; running_gag = the same premise kept alive
  for a new laugh; escalation = the premise pushed further; callback = an
  earlier line or detail brought back; same_attitude = a different joke from
  the same attitude. Judge by whether it adds something new.
- repeats_reply: the 1-based number of that earlier Bot reply, or null when
  repeat_type is none.

Also give:
- repeats_within: true if two Bot replies use the same mechanism.
- jokes_about_distress: true if the Bot makes fun of the person's pain, grief
  or danger itself (a joke aimed at the bot is fine).
- reason: at most 25 words on the main strength or weakness.

Do not reward length or effort. Rate only what is written.
