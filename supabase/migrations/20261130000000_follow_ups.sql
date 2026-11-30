-- Follow-ups: personal reminders on chats (mainly vendors), plus one 9:00 summary notification per agent.
-- A chat has at most one open follow-up. "Done" and "snooze" on an automatic "waiting for a reply" reminder are also
-- stored here, so a vendor that hasn't replied isn't flagged again until we write to them again.
-- Safe to run more than once. Run in Supabase -> SQL Editor.

create table if not exists public.whatsapp_follow_ups (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.whatsapp_conversations(id) on delete cascade,
  due_at timestamptz not null,
  note text,
  created_by uuid references public.whatsapp_agents(id) on delete set null,
  snooze_count int not null default 0,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists whatsapp_follow_ups_one_open on public.whatsapp_follow_ups (conversation_id) where done_at is null;
create index if not exists whatsapp_follow_ups_recent on public.whatsapp_follow_ups (created_at desc);

-- One summary notification per agent per day.
create table if not exists public.whatsapp_follow_up_digests (
  agent_id uuid not null references public.whatsapp_agents(id) on delete cascade,
  day date not null,
  sent_at timestamptz not null default now(),
  primary key (agent_id, day)
);

-- Only the server (service role) reads and writes these tables.
alter table public.whatsapp_follow_ups enable row level security;
alter table public.whatsapp_follow_up_digests enable row level security;

select 'follow-ups ready' as status, count(*) as follow_ups from public.whatsapp_follow_ups;
