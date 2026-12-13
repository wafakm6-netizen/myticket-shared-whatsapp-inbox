-- Auto reply: instant answers + a diagnostics table. Safe to run more than once. Run in Supabase -> SQL Editor.
-- Until this runs, instant answers count as ON whenever the auto reply is on, and can't be switched off on their own;
-- the coming-soon diagnostics keep using their old file.

-- Instant answers: typed questions are answered as they arrive (their topic's quick reply, or the menu).
-- Off: the menu is sent after `delay_seconds` without an answer, as before.
alter table public.whatsapp_auto_reply_settings add column if not exists instant_answers boolean not null default true;

-- Why the auto reply did or didn't answer a message (shown in Workspace settings). Old rows are removed after 30 days.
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
