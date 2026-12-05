create table coptle.generated_runs (
  run_date date primary key
);
create table coptle.generated_drafts (
  version_id uuid primary key references coptle.puzzle_versions,
  run_date date not null references coptle.generated_runs
);
alter table coptle.generated_runs enable row level security;
alter table coptle.generated_drafts enable row level security;
revoke all on coptle.generated_runs, coptle.generated_drafts from public, anon, authenticated, service_role, coptle_studio, coptle_play;

create function coptle.studio_generation_open()
returns boolean language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  perform coptle.editorial_person('draft');
  return not exists (select 1 from coptle.generated_runs where run_date = (now() at time zone 'America/New_York')::date)
    and (select count(*) from coptle.studio_generated_versions() as g
      where not exists (select 1 from coptle.approved_versions as a where a.version_id = g.version_id)
      and not exists (select 1 from coptle.content_reviews as r where r.version_id = g.version_id and r.decision = 'rejected')
      and not exists (select 1 from coptle.withdrawn_versions as w where w.version_id = g.version_id)) < 36;
end;
$$;

create function coptle.studio_store_generated(drafts jsonb)
returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare
  today date := (now() at time zone 'America/New_York')::date;
  d jsonb;
  created uuid;
  count integer := 0;
begin
  perform coptle.editorial_person('draft');
  perform pg_advisory_xact_lock(153923418, 1);
  if not coptle.studio_generation_open() then return 0; end if;
  if jsonb_typeof(drafts) is distinct from 'array' or jsonb_array_length(drafts) not between 1 and 18
    or octet_length(drafts::text) > 200000 then
    raise exception 'Invalid generated batch' using errcode = '23514';
  end if;
  insert into coptle.generated_runs values (today);
  for d in select value from jsonb_array_elements(drafts) loop
    if not coalesce(coptle.playable_payload(d->>'game', d->>'difficulty', d->'payload'), false)
      or length(d->>'citation') > 500 then
      raise exception 'Invalid generated draft' using errcode = '23514';
    end if;
    if exists (select 1 from coptle.puzzle_versions as v where v.game = d->>'game'
      and lower(trim(v.payload->>'answer')) = lower(trim(d->'payload'->>'answer'))) then continue; end if;
    created := coptle.editorial_draft(null, d->>'game', d->>'difficulty', d->>'category',
      d->>'inventory', d->>'citation', d->>'license', d->'payload');
    insert into coptle.generated_drafts values (created, today);
    count := count + 1;
  end loop;
  return count;
end;
$$;

create function coptle.studio_generated_versions()
returns table(version_id uuid) language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if cardinality(coptle.editorial_capabilities()) = 0 then raise exception 'Editorial access required' using errcode = '42501'; end if;
  -- Mark revisions of generated puzzles too so a corrected draft returns to the queue.
  return query select v.id from coptle.puzzle_versions as v where exists (
    select 1 from coptle.generated_drafts as g join coptle.puzzle_versions as first on first.id = g.version_id
    where first.puzzle_id = v.puzzle_id
  ) and not exists (select 1 from coptle.puzzle_versions as newer where newer.puzzle_id = v.puzzle_id and newer.version > v.version);
end;
$$;

create function coptle.studio_approve_generated(target uuid)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare
  review_kind text;
  puzzle coptle.puzzle_versions%rowtype;
  slot date;
  existing uuid;
begin
  perform coptle.editorial_person('publish');
  foreach review_kind in array array['source','theology','gameplay'] loop
    perform coptle.editorial_person(review_kind);
  end loop;
  select * into puzzle from coptle.puzzle_versions where id = target;
  if not found then raise exception 'Draft unavailable' using errcode = '23514'; end if;
  perform 1 from coptle.puzzles where id = puzzle.puzzle_id for update;
  if not exists (select 1 from coptle.studio_generated_versions() where version_id = target)
    or exists (select 1 from coptle.withdrawn_versions where version_id = target)
    or exists (select 1 from coptle.content_reviews where version_id = target and decision = 'rejected')
    or not coalesce(coptle.playable_payload(puzzle.game, puzzle.difficulty, puzzle.payload), false)
    or exists (select 1 from coptle.sources where id = puzzle.source_id and length(trim(citation)) > 500) then
    raise exception 'Draft unavailable' using errcode = '23514';
  end if;
  if exists (select 1 from coptle.approved_versions where version_id = target) then return; end if;
  foreach review_kind in array array['source','theology','gameplay'] loop
    if not exists (select 1 from coptle.content_reviews as review where review.version_id = target and review.stage = review_kind) then
      perform coptle.editorial_review(target, review_kind, 'approved');
    end if;
  end loop;
  perform coptle.editorial_approve(target);
  if puzzle.inventory = 'daily' then
    perform pg_advisory_xact_lock(153923418, 2);
    select candidate.date, d.version_id into slot, existing
      from (select (now() at time zone 'America/New_York')::date + n as date
        from generate_series(0, 89) as n) as candidate
      left join coptle.daily_puzzles as d
        on d.puzzle_date = candidate.date and d.game = puzzle.game and d.difficulty = puzzle.difficulty
      where d.version_id is null or exists (select 1 from coptle.withdrawn_versions as w where w.version_id = d.version_id)
      order by candidate.date limit 1;
    if slot is null then raise exception 'Schedule full' using errcode = '23514'; end if;
    if existing is null then
      perform coptle.editorial_schedule(target, slot);
    else
      update coptle.daily_puzzles set version_id = target
        where puzzle_date = slot and game = puzzle.game and difficulty = puzzle.difficulty and version_id = existing;
    end if;
  end if;
end;
$$;

revoke all on function coptle.studio_generation_open(), coptle.studio_store_generated(jsonb),
 coptle.studio_generated_versions(), coptle.studio_approve_generated(uuid) from public, anon, authenticated, service_role;
grant execute on function coptle.studio_generation_open(), coptle.studio_store_generated(jsonb),
 coptle.studio_generated_versions(), coptle.studio_approve_generated(uuid) to coptle_studio;
