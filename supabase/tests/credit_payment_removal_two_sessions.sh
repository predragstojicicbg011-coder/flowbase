#!/bin/bash
# A credit payment deleted by another session while remove_credit_payment
# waits for its rows (20261209090000, remove_credit_payment).
#
# NEVER ON LIVE. A THROWAWAY CLUSTER ONLY, on this machine. The script refuses
# to run when the database has the pg_net extension, and it only ever
# connects to localhost. Its fixtures are COMMITTED (two sessions cannot share
# a rolled-back transaction) and left behind: one more reason it is for a
# throwaway cluster only. Every name and figure is invented.
#
#   bash supabase/tests/credit_payment_removal_two_sessions.sh <port> <database>
#
# Run it with the kit's environment as it is; the script sets its own
# encoding (PGCLIENTENCODING=UTF8) and sends its UTF-8 fixtures on standard
# input, as credit_payment_removal_cascade_two_sessions.sh does.
#
# What it proves, which one transaction cannot: session B soft-deletes a
# payment's bank line and leg and holds its transaction open for 4 s; session
# A asks remove_credit_payment(<the leg>) 1 s later. A reads the leg as live
# (B has not committed), then WAITS for B's row locks when it locks the
# payment's rows; when B commits, the leg is no longer a live row of the
# payment, and A must be refused as not there (P0002) -- not "succeed" with
# nothing removed, and not hand an empty set to credit_payment_unsettle.
# Delete the `if v_rows is null or not (p_row = any (v_rows))` guard from a
# copy of the function and this script FAILs.
#
# Ends PASS or FAIL.

set -u
# The fixtures hold UTF-8 text (an em dash); a Windows console code page
# would otherwise be taken as the client encoding.
export PGCLIENTENCODING=UTF8
PORT="${1:?port}"
DB="${2:?database}"
P="psql -X -q -At -h localhost -p $PORT -U postgres -d $DB"

if [ "$($P -c "select count(*) from pg_extension where extname = 'pg_net'")" != "0" ]; then
  echo "REFUSED: $DB has the pg_net extension, so it is not a throwaway cluster. Nothing was run."
  exit 2
fi

CO=c0000000-0000-4000-8000-00000000d2f1
ADMIN=a0000000-0000-4000-8000-00000000d2f1
CR=c4000000-0000-4000-8000-00000000d2f1
INST=c5000000-0000-4000-8000-00000000d2f1
LINE=c6000000-0000-4000-8000-00000000d2f1
LEG=c7000000-0000-4000-8000-00000000d2f1
AS="select set_config('request.jwt.claims', '{\"sub\":\"$ADMIN\",\"role\":\"authenticated\"}', false);"

# The fixtures go in on standard input, so their UTF-8 text reaches psql as
# it is, whatever code page the shell would convert an argument to.
$P -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: the fixtures could not be written"; exit 1; }
$AS
insert into public.companies (id, name) values ('$CO', 'Company Example (two sessions)') on conflict do nothing;
insert into auth.users (id, email) values ('$ADMIN', 'two-sessions@example.invalid') on conflict do nothing;
insert into public.profiles (id, full_name, email, role, company_access)
values ('$ADMIN', 'Admin Example', 'two-sessions@example.invalid', 'administrator', '{}') on conflict (id) do nothing;
delete from public.credit_installments where id = '$INST';
update public.transactions set credit_payment_id = null where id in ('$LINE', '$LEG');
delete from public.transactions where id in ('$LEG', '$LINE');
delete from public.credits where id = '$CR';
insert into public.credits (id, company_id, name, bank, principal_amount, currency, status, kind)
values ('$CR', '$CO', 'Credit Example', 'Bank Example', 1000, 'EUR', 'active', 'annuity');
insert into public.credit_installments (id, credit_id, installment_no, due_date, total_amount, paid_amount, status, transaction_id)
values ('$INST', '$CR', 1, current_date, 500, 500, 'paid', null);
insert into public.transactions (id, company_id, transaction_date, type, currency, amount, pl_impact, note)
values ('$LINE', '$CO', current_date, 'credit_payment', 'EUR', 500, false, 'Bank wording');
insert into public.transactions (id, company_id, transaction_date, type, tx_subtype, currency, amount, pl_impact, note,
                                 credit_payment_id, credit_installment_id)
values ('$LEG', '$CO', current_date, 'credit_payment', 'expense', 'EUR', 500, true,
        'Glavnica — Credit Example #1 (500,00 EUR)', '$LINE', '$INST');
update public.credit_installments set transaction_id = '$LINE' where id = '$INST';
SQL

( $P -c "$AS begin; update public.transactions set deleted_at = now(), deleted_by = '$ADMIN' where id in ('$LINE', '$LEG'); select 'B deleted at ' || clock_timestamp()::time(0); select pg_sleep(4); commit; select 'B committed ' || clock_timestamp()::time(0);" 2>&1 | sed 's/^/  /' ) &
sleep 1
OUT=$($P -c "$AS set role authenticated;
do \$\$
declare v_state text; v_msg text; v_res jsonb;
begin
  begin
    v_res := public.remove_credit_payment('$LEG');
    v_state := 'none'; v_msg := v_res::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  raise notice 'A answered [%] % at %', v_state, v_msg, clock_timestamp()::time(0);
end \$\$;" 2>&1)
wait
echo "  $OUT"

if echo "$OUT" | grep -qF "A answered [P0002] Taj red ne postoji, već je obrisan ili vam nije vidljiv. Ništa nije uklonjeno."; then
  if [ "$($P -c "select paid_amount::text || '/' || status from public.credit_installments where id = '$INST'")" = "500.00/paid" ]; then
    echo "PASS: the row deleted while A waited was refused as not there, and A changed nothing"
    exit 0
  fi
  echo "FAIL: A was refused, but the instalment changed"
  exit 1
fi
echo "FAIL: A was not refused as not there"
exit 1
