-- Auto reply: instant answers + a diagnostics table. Safe to run more than once. Run in Supabase -> SQL Editor.
-- Also creates the auto reply tables themselves (from 20261121000000_auto_reply_menu.sql) if they don't exist yet, so
-- this one script sets everything up. The auto reply starts switched OFF: turn it on in Workspace settings.

-- 0. Stop with a clear message if this isn't the inbox's database (the auto reply hangs off its chats table).
do $check$
begin
  if to_regclass('public.whatsapp_conversations') is null then
    raise exception 'This Supabase project has no inbox tables (public.whatsapp_conversations is missing). Open the project whose ID is in NEXT_PUBLIC_SUPABASE_URL (Vercel -> Settings -> Environment Variables) and run this script there.';
  end if;
end
$check$;

-- 1. Auto reply settings and log (unchanged from 20261121000000_auto_reply_menu.sql; skipped if they already exist).

create table if not exists public.whatsapp_auto_reply_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default false,
  delay_seconds int not null default 60 check (delay_seconds between 30 and 3600),
  cooldown_hours int not null default 12 check (cooldown_hours between 1 and 168),
  intro_ar text not null,
  intro_en text not null,
  button_ar text not null default 'اختر الموضوع',
  button_en text not null default 'Choose a topic',
  handoff_ar text not null,
  handoff_en text not null,
  options jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
-- Who last saved the settings: linked to the agents table when there is one.
do $fk$
begin
  if to_regclass('public.whatsapp_agents') is not null and not exists (select 1 from pg_constraint where conname = 'whatsapp_auto_reply_settings_updated_by_fkey') then
    alter table public.whatsapp_auto_reply_settings add constraint whatsapp_auto_reply_settings_updated_by_fkey foreign key (updated_by) references public.whatsapp_agents(id) on delete set null;
  end if;
end
$fk$;

insert into public.whatsapp_auto_reply_settings (id, enabled, intro_ar, intro_en, handoff_ar, handoff_en, options)
values (1, false,
  $t$أهلاً بك في myticket.om 🧡
فريقنا بيرد عليك في أقرب وقت. وعشان نخدمك أسرع، اختر موضوع رسالتك:$t$,
  $t$Welcome to myticket.om 🧡
Our team will reply shortly. To help us serve you faster, please choose a topic:$t$,
  $t$تمام 🧡 وصلت رسالتك لفريق الدعم، وبيتابع معك موظف في أقرب وقت.$t$,
  $t$Thank you 🧡 Your message is with our support team, and someone will follow up with you shortly.$t$,
  $j$[
    {"id":"ticket","title_ar":"التذكرة ما وصلتني","title_en":"Ticket not received","description_ar":"ما لقيت التذكرة في الإيميل أو في تذاكري","description_en":"Not in my email or My Tickets","reply_code":"QR02","handoff":false,"tag":"Ticket not received"},
    {"id":"price","title_ar":"أسعار ومواعيد","title_en":"Prices & dates","description_ar":"سعر فعالية أو تجربة ومواعيدها","description_en":"Price and dates of an event or experience","reply_code":"QR16","handoff":false,"tag":"Price & dates"},
    {"id":"booking","title_ar":"أبي أحجز","title_en":"I want to book","description_ar":"طريقة الحجز في myticket.om","description_en":"How to book on myticket.om","reply_code":"QR06","handoff":false,"tag":"Booking"},
    {"id":"refund","title_ar":"إلغاء أو استرداد","title_en":"Cancel or refund","description_ar":"إلغاء حجز أو استرجاع مبلغ","description_en":"Cancel a booking or get money back","reply_code":null,"handoff":true,"tag":"Cancel / refund"},
    {"id":"agent","title_ar":"أبي أكلم موظف","title_en":"Talk to our team","description_ar":"موضوع ثاني","description_en":"Something else","reply_code":null,"handoff":true,"tag":"Wants an agent"}
  ]$j$::jsonb)
on conflict (id) do nothing;

-- One row per automatic message, so a customer never gets the menu twice for the same message or within the cooldown.
create table if not exists public.whatsapp_auto_reply_log (
  id bigserial primary key,
  conversation_id uuid not null references public.whatsapp_conversations(id) on delete cascade,
  trigger_external_id text not null,
  kind text not null check (kind in ('menu', 'answer')),
  option_id text,
  external_id text,
  created_at timestamptz not null default now()
);
create unique index if not exists whatsapp_auto_reply_log_once on public.whatsapp_auto_reply_log (trigger_external_id, kind);
create index if not exists whatsapp_auto_reply_log_recent on public.whatsapp_auto_reply_log (conversation_id, created_at desc);

-- Only the server (service role) reads and writes these tables.
alter table public.whatsapp_auto_reply_settings enable row level security;
alter table public.whatsapp_auto_reply_log enable row level security;


-- 2. Instant answers: typed questions are answered as they arrive (their topic's quick reply, or the menu).
-- Off: the menu is sent after `delay_seconds` without an answer, as before.
alter table public.whatsapp_auto_reply_settings add column if not exists instant_answers boolean not null default true;

-- 3. Why the auto reply did or didn't answer a message (shown in Workspace settings). Old rows are removed after 30 days.
create table if not exists public.whatsapp_auto_reply_checks (
  id bigserial primary key,
  source text not null check (source in ('coming_soon', 'topic')),
  text text not null default '',
  product text,
  result text not null check (result in ('sent', 'skipped', 'failed')),
  reason text not null,
  created_at timestamptz not null default now()
);
create index if not exists whatsapp_auto_reply_checks_recent on public.whatsapp_auto_reply_checks (source, created_at desc);
create index if not exists whatsapp_auto_reply_checks_age on public.whatsapp_auto_reply_checks (created_at);

-- Only the server (service role) reads and writes it.
alter table public.whatsapp_auto_reply_checks enable row level security;

select enabled, instant_answers from public.whatsapp_auto_reply_settings;
