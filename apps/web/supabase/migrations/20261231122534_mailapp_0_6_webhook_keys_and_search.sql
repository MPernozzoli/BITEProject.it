-- Schema richiesto da @pynkstudio/mailapp 0.6.0 (runtime mailbox).
--
-- Va applicata PRIMA di pubblicare il codice: senza queste chiavi il webhook
-- non salva né la posta ricevuta né gli eventi di consegna, e senza
-- `search_tsv` la ricerca nella casella risponde con un errore.
-- È compatibile con il codice 0.4.2 e si può rieseguire.

-- 1. Chiave del messaggio ricevuto ------------------------------------------
--
-- Il webhook salva con upsert su `resend_email_id`: serve un indice unico NON
-- parziale (PostgREST non può nominare il predicato di un indice parziale).
--
-- Se uno stesso messaggio è stato salvato più volte (ritentativi del webhook),
-- nessuna riga viene cancellata: una tiene la chiave (quella con stella, poi la
-- più vecchia), le altre la spostano in `duplicate_resend_email_id` e restano
-- in casella. Per annullare basta riportare il valore in `resend_email_id`
-- dopo aver tolto l'indice.

alter table public.inbound_emails
  add column if not exists duplicate_resend_email_id text;

with ranked as (
  select id,
         row_number() over (
           partition by resend_email_id
           order by starred desc, created_at, id
         ) as position
  from public.inbound_emails
  where resend_email_id is not null
)
update public.inbound_emails as e
set duplicate_resend_email_id = e.resend_email_id,
    resend_email_id = null
from ranked
where ranked.id = e.id
  and ranked.position > 1;

create unique index if not exists inbound_emails_resend_email_id_uidx
  on public.inbound_emails (resend_email_id);

-- 2. Chiave degli eventi di consegna ----------------------------------------
-- Header `svix-id`. Le righe storiche restano NULL, ammesso dall'indice unico.

alter table public.email_tracking_events
  add column if not exists provider_event_id text;

create unique index if not exists email_tracking_events_provider_event_uidx
  on public.email_tracking_events (provider_event_id);

-- 3. Ricerca full-text (da mailapp 20260905_mail_fulltext_search.sql) -------

create extension if not exists unaccent with schema extensions;

-- Le colonne generate pretendono funzioni immutabili; lo schema
-- dell'estensione va risolto perché può essere già installata altrove.
do $$
declare
  v_schema text;
begin
  if to_regprocedure('public.mailapp_unaccent(text)') is null then
    select n.nspname into v_schema
    from pg_extension e
    join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'unaccent';

    execute format(
      'create function public.mailapp_unaccent(text) returns text
         language sql immutable parallel safe strict
         as $f$ select %I.unaccent(%L::regdictionary, $1) $f$',
      v_schema, format('%I.unaccent', v_schema));
  end if;
end $$;

create or replace function public.mailapp_join(text[])
returns text
language sql
immutable
parallel safe
as $$ select coalesce(array_to_string($1, ' '), '') $$;

alter table public.inbound_emails
  add column if not exists search_tsv tsvector
  generated always as (
    to_tsvector(
      'simple',
      public.mailapp_unaccent(
        coalesce(from_address, '') || ' ' ||
        coalesce(from_name, '') || ' ' ||
        public.mailapp_join(to_addresses) || ' ' ||
        coalesce(subject, '') || ' ' ||
        left(coalesce(text_body, ''), 200000)
      )
    )
  ) stored;

alter table public.sent_emails
  add column if not exists search_tsv tsvector
  generated always as (
    to_tsvector(
      'simple',
      public.mailapp_unaccent(
        coalesce(from_address, '') || ' ' ||
        coalesce(from_name, '') || ' ' ||
        public.mailapp_join(to_addresses) || ' ' ||
        coalesce(subject, '') || ' ' ||
        left(coalesce(text_body, ''), 200000)
      )
    )
  ) stored;

create index if not exists inbound_emails_search_idx
  on public.inbound_emails using gin (search_tsv);

create index if not exists sent_emails_search_idx
  on public.sent_emails using gin (search_tsv);
