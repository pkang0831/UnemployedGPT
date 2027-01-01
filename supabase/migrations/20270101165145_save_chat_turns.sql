-- Saves a logged-in user's turns (new ones and changed votes) and keeps only
-- the newest p_keep of them, the same number the browser keeps. The server
-- checks every field first; the table's checks are a second line. Only the
-- server (service_role) may call it.
create function public.save_chat_turns(p_user_id uuid, p_turns jsonb, p_keep integer)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into public.chat_turns (
    user_id, turn_id, chat_id, created_at, language, persona_id, mood_id,
    prompt, reply, generator, joke_id, retry_of_turn_id, vote, updated_at
  )
  select
    p_user_id, turn.turn_id, turn.chat_id, turn.created_at, turn.language,
    turn.persona_id, turn.mood_id, turn.prompt, turn.reply, turn.generator,
    turn.joke_id, turn.retry_of_turn_id, turn.vote, now()
  from jsonb_to_recordset(p_turns) as turn(
    turn_id text, chat_id text, created_at timestamptz, language text,
    persona_id text, mood_id text, prompt text, reply text, generator text,
    joke_id text, retry_of_turn_id text, vote text
  )
  on conflict (user_id, turn_id) do update
  set chat_id = excluded.chat_id,
      created_at = excluded.created_at,
      language = excluded.language,
      persona_id = excluded.persona_id,
      mood_id = excluded.mood_id,
      prompt = excluded.prompt,
      reply = excluded.reply,
      generator = excluded.generator,
      joke_id = excluded.joke_id,
      retry_of_turn_id = excluded.retry_of_turn_id,
      vote = excluded.vote,
      updated_at = now();

  delete from public.chat_turns
  where user_id = p_user_id
    and turn_id not in (
      select kept.turn_id
      from public.chat_turns as kept
      where kept.user_id = p_user_id
      order by kept.created_at desc nulls last, kept.updated_at desc
      limit p_keep
    );
end;
$$;

revoke execute on function public.save_chat_turns(uuid, jsonb, integer)
from public, anon, authenticated;
grant execute on function public.save_chat_turns(uuid, jsonb, integer) to service_role;
