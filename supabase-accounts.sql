-- Inktrigue accounts: run this once in Supabase → SQL Editor → New query → Run.
-- Safe to run again (it only creates what's missing).

create table if not exists public.inktrigue_accounts (
  id            uuid primary key,
  email         text not null unique,
  username      text not null,
  username_key  text not null unique,      -- lower-case username, so "Nana" and "nana" can't both exist
  password_hash text not null,             -- scrypt hash, never the real password
  created_at    timestamptz not null default now(),
  last_login    timestamptz
);

create table if not exists public.inktrigue_stories (
  account_id  uuid primary key references public.inktrigue_accounts(id) on delete cascade,
  data        jsonb not null,              -- all of this person's stories
  story_count integer not null default 0,
  updated_at  timestamptz not null default now()
);

-- Lock the tables: only the server (with the secret key) can read or write them.
alter table public.inktrigue_accounts enable row level security;
alter table public.inktrigue_stories  enable row level security;
