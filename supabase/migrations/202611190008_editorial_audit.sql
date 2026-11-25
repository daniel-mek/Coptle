create table coptle.editorial_audit (
  id bigint generated always as identity primary key,
  recorded_at timestamptz not null default clock_timestamp(),
  actor_id uuid,
  action text not null check (action in (
    'draft_created','revision_created','review_recorded','version_approved',
    'puzzle_scheduled','schedule_replaced','schedule_removed','version_withdrawn',
    'drafts_imported','report_moderated'
  )),
  version_id uuid,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object')
);
alter table coptle.editorial_audit enable row level security;
revoke all on coptle.editorial_audit from public, anon, authenticated, service_role, coptle_play, coptle_editorial, coptle_studio;

create function coptle.record_editorial_audit() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  permission text;
  entry_action text;
  entry_version uuid;
  actor uuid;
  entry_metadata jsonb := '{}'::jsonb;
begin
  case TG_TABLE_NAME
    when 'puzzle_versions' then
      permission := 'draft';
      entry_action := case when new.version = 1 then 'draft_created' else 'revision_created' end;
      entry_version := new.id;
      entry_metadata := jsonb_build_object('version', new.version, 'game', new.game, 'difficulty', new.difficulty);
    when 'content_reviews' then
      permission := new.stage;
      entry_action := 'review_recorded';
      entry_version := new.version_id;
      entry_metadata := jsonb_build_object('stage', new.stage, 'decision', new.decision);
    when 'approved_versions' then
      permission := 'publish';
      entry_action := 'version_approved';
      entry_version := new.version_id;
    when 'daily_puzzles' then
      permission := 'publish';
      if TG_OP = 'DELETE' then
        entry_action := 'schedule_removed';
        entry_version := old.version_id;
        entry_metadata := jsonb_build_object('date', old.puzzle_date);
      else
        if TG_OP = 'UPDATE' and old is not distinct from new then return null; end if;
        entry_action := case when TG_OP = 'UPDATE' then 'schedule_replaced' else 'puzzle_scheduled' end;
        entry_version := new.version_id;
        entry_metadata := jsonb_build_object('date', new.puzzle_date);
        if TG_OP = 'UPDATE' then
          entry_metadata := entry_metadata || jsonb_build_object('previous_version_id', old.version_id, 'previous_date', old.puzzle_date);
        end if;
      end if;
    when 'withdrawn_versions' then
      permission := 'publish';
      entry_action := 'version_withdrawn';
      entry_version := new.version_id;
    when 'draft_imports' then
      permission := 'draft';
      entry_action := 'drafts_imported';
      entry_metadata := jsonb_build_object('count', new.draft_count);
    when 'content_report_events' then
      permission := 'publish';
      entry_action := 'report_moderated';
      select r.version_id into entry_version from coptle.content_reports as r where r.id = new.report_id;
      entry_metadata := jsonb_build_object('report_id', new.report_id, 'status', new.status);
    else
      raise exception 'Unexpected editorial audit source';
  end case;

  if permission = any(coptle.editorial_capabilities()) then
    actor := coptle.editorial_person(permission);
  end if;
  insert into coptle.editorial_audit(actor_id, action, version_id, metadata)
    values (actor, entry_action, entry_version, entry_metadata);
  return null;
end;
$$;

create trigger audit_puzzle_versions after insert on coptle.puzzle_versions
  for each row execute function coptle.record_editorial_audit();
create trigger audit_reviews after insert on coptle.content_reviews
  for each row execute function coptle.record_editorial_audit();
create trigger audit_approvals after insert on coptle.approved_versions
  for each row execute function coptle.record_editorial_audit();
create trigger audit_schedules after insert or update or delete on coptle.daily_puzzles
  for each row execute function coptle.record_editorial_audit();
create trigger audit_withdrawals after insert on coptle.withdrawn_versions
  for each row execute function coptle.record_editorial_audit();
create trigger audit_imports after insert on coptle.draft_imports
  for each row execute function coptle.record_editorial_audit();
create trigger audit_report_moderation after insert on coptle.content_report_events
  for each row execute function coptle.record_editorial_audit();

create trigger immutable_editorial_audit before update or delete on coptle.editorial_audit
  for each row execute function coptle.immutable_record();

create function coptle.studio_editorial_audit(before_id bigint default null)
returns table(id text, recorded_at timestamptz, actor_id uuid, action text, version_id uuid, metadata jsonb)
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  perform coptle.editorial_person('publish');
  return query select e.id::text, e.recorded_at, e.actor_id, e.action, e.version_id, e.metadata
    from coptle.editorial_audit as e where before_id is null or e.id < before_id
    order by e.id desc limit 26;
end;
$$;

revoke all on function coptle.record_editorial_audit(), coptle.studio_editorial_audit(bigint)
  from public, anon, authenticated, service_role;
grant execute on function coptle.studio_editorial_audit(bigint) to coptle_studio;
