-- 2026-12-03: a dedicated account ("namenski racun") is never the primary one.
--
-- Why: a partner may hold a dedicated account for sick-leave refunds
-- (bolovanje). It is not subject to blocking, so it must not be offered for
-- payment and must never be the partner's primary account.
--
-- Rules:
--   * the check constraint forbids is_dedicated and is_primary together;
--   * a BEFORE row trigger resolves the conflict before the constraint is
--     checked: an explicit attempt (a dedicated account switched to primary)
--     is refused with an error; otherwise a dedicated account simply loses
--     the primary flag. It touches no other row, so a multi-row UPDATE is safe;
--   * an AFTER row trigger then promotes: when a dedicated account has just
--     been written (or a dedicated mark has just been removed) and the
--     partner has no primary account, the oldest ordinary account becomes
--     primary. It runs after the row is written, so it never meets a row of
--     the same statement that is still waiting to be updated.
-- Safe to run twice.

alter table public.partner_accounts
  add column if not exists is_dedicated boolean not null default false;

alter table public.partner_accounts
  drop constraint if exists partner_accounts_namenski_nije_glavni;
alter table public.partner_accounts
  add constraint partner_accounts_namenski_nije_glavni
  check (not (is_dedicated and coalesce(is_primary, false)));

create or replace function public.partner_accounts_namenski()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if not (NEW.is_dedicated and coalesce(NEW.is_primary, false)) then
    return NEW;
  end if;

  if TG_OP = 'UPDATE'
     and OLD.is_dedicated and NEW.is_dedicated
     and not coalesce(OLD.is_primary, false) then
    raise exception 'Namenski račun ne može biti glavni.';
  end if;

  NEW.is_primary := false;

  return NEW;
end;
$$;

drop trigger if exists partner_accounts_namenski on public.partner_accounts;
create trigger partner_accounts_namenski
  before insert or update of is_primary, is_dedicated on public.partner_accounts
  for each row execute function public.partner_accounts_namenski();

create or replace function public.partner_accounts_namenski_glavni()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if not (NEW.is_dedicated
          or (TG_OP = 'UPDATE' and OLD.is_dedicated and not NEW.is_dedicated)) then
    return NEW;
  end if;

  if not exists (
    select 1 from public.partner_accounts
    where partner_id = NEW.partner_id and coalesce(is_primary, false)
  ) then
    update public.partner_accounts
    set is_primary = true
    where id = (
      select id from public.partner_accounts
      where partner_id = NEW.partner_id and not is_dedicated
      order by created_at, id
      limit 1
    );
  end if;

  return NEW;
end;
$$;

drop trigger if exists partner_accounts_namenski_glavni on public.partner_accounts;
create trigger partner_accounts_namenski_glavni
  after insert or update of is_primary, is_dedicated on public.partner_accounts
  for each row execute function public.partner_accounts_namenski_glavni();
