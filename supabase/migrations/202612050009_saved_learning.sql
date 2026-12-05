create table coptle.saved_learning (
  token_hash text not null references coptle.play_guests on delete cascade,
  version_id uuid not null references coptle.approved_versions,
  saved_at timestamptz not null default now(),
  primary key (token_hash, version_id)
);
alter table coptle.saved_learning enable row level security;
revoke all on coptle.saved_learning from public, anon, authenticated, service_role, coptle_play, coptle_editorial, coptle_studio;

create function coptle.play_save_learning(subject_hash text, board_id uuid)
returns text language plpgsql security definer set search_path = pg_catalog as $$
declare
  target_version uuid;
begin
  perform 1 from coptle.play_guests where token_hash = subject_hash and expires_at > now() for update;
  if not found then return 'unavailable'; end if;
  select s.version_id into target_version
    from coptle.play_sessions as s
    where s.token_hash = subject_hash and s.board->>'id' = board_id::text
      and s.board->>'outcome' in ('won', 'lost')
      and not exists (select 1 from coptle.withdrawn_versions as w where w.version_id = s.version_id);
  if not found then return 'unavailable'; end if;
  if exists (select 1 from coptle.saved_learning as l where l.token_hash = subject_hash and l.version_id = target_version)
    then return 'duplicate'; end if;
  delete from coptle.saved_learning as l using coptle.withdrawn_versions as w
    where l.token_hash = subject_hash and l.version_id = w.version_id;
  if (select count(*) from coptle.saved_learning as l where l.token_hash = subject_hash) >= 100 then return 'limited'; end if;
  insert into coptle.saved_learning(token_hash, version_id) values (subject_hash, target_version);
  return 'saved';
end;
$$;

create function coptle.play_remove_learning(subject_hash text, target_version uuid)
returns void language sql security definer set search_path = pg_catalog as $$
  delete from coptle.saved_learning as l using coptle.play_guests as g
    where l.token_hash = subject_hash and l.version_id = target_version
      and g.token_hash = l.token_hash and g.expires_at > now();
$$;

create function coptle.play_list_learning(subject_hash text)
returns table(version_id uuid, game text, difficulty text, answer text, explanation text, citation text)
language sql stable security definer set search_path = pg_catalog as $$
  select l.version_id, v.game, v.difficulty, v.payload->>'answer', v.payload->>'explanation', s.citation
  from coptle.saved_learning as l join coptle.play_guests as g using (token_hash)
  join coptle.puzzle_versions as v on v.id = l.version_id
  join coptle.sources as s on s.id = v.source_id
  where l.token_hash = subject_hash and g.expires_at > now()
    and not exists (select 1 from coptle.withdrawn_versions as w where w.version_id = l.version_id)
  order by l.saved_at desc, l.version_id;
$$;

revoke all on function coptle.play_save_learning(text, uuid), coptle.play_remove_learning(text, uuid),
  coptle.play_list_learning(text) from public, anon, authenticated, service_role;
grant execute on function coptle.play_save_learning(text, uuid), coptle.play_remove_learning(text, uuid),
  coptle.play_list_learning(text) to coptle_play;
