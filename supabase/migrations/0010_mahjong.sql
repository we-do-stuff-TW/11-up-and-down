-- 0010 台灣麻將的房間（plan 0011）：進房間跟朋友連線打。
--
-- 為什麼不用 11 那三張表：rooms 的欄位、game_commit 寫回的欄位都是照 11 的規則一欄一欄寫死的，
-- 混在一起的話每次改麻將都可能弄壞正在用的 11。共用的只有 players（同一個 Google 帳號、同一個 pid）。
--
-- 這支只「新增」：五張表、六支函式、三條讀取規則。不碰 rooms／hands／chat／results——
-- 11 的函式與網頁照常跑，所以先跑這支、再部署 mahjong 函式、最後推網頁，中間沒有空窗。
--
-- 誰能做什麼：
--   mj_rooms   房號、座位、規則、誰在線上。登入的人讀得到（跟 rooms 一樣，知道房號就看得到誰坐著），只有函式寫。
--   mj_hands   每個座位自己看得到的那一份（手牌、摸到什麼、能不能吃碰胡）。只有坐在那個位子的人讀得到自己那一列。
--   mj_secret  整副牌。沒有任何讀取規則，也不給 anon／authenticated 任何權限，只有函式碰得到。
--   mj_chat    同一桌的人讀得到（形狀照 0009）。chat 綁著 rooms(code)，不能共用。
--   mj_results 自己的戰績自己讀得到（形狀照 0004）。
--
-- 改回去（整支拿掉）：
--   alter publication supabase_realtime drop table public.mj_rooms, public.mj_hands, public.mj_chat;
--   drop table public.mj_results, public.mj_chat, public.mj_hands, public.mj_secret, public.mj_rooms;
--   drop function public.mj_load(text), public.mj_commit(text, int, jsonb, text, bigint, jsonb, jsonb),
--     public.mj_seen(text, text, bigint), public.mj_seated(text),
--     public.mj_say(text, text, text, text, int), public.mj_since(text, bigint, int);

-- ── 房間 ──
create table if not exists public.mj_rooms (
  code       text        primary key,
  rev        int         not null default 0,          -- 每一步加一；寫回去時對不上就整包不寫（0007 同一招）
  phase      text        not null default 'lobby' check (phase in ('lobby', 'play', 'over')),
  host_pid   text,
  cfg        jsonb       not null,                    -- {rounds, base, unit}
  seats      jsonb       not null,                    -- 永遠四格：[{kind: human|ai|open, pid, name, av, auto}]
  ready      jsonb       not null default '[]',       -- 這一局看完結算、按了下一局的人
  match      int         not null default 1,          -- 同一間房的第幾場
  seen       jsonb       not null default '{}',       -- 報到：pid → 毫秒
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- 整副牌與還沒給人看的事件。{m, g, ev, n, due, ask}，形狀住在函式裡
create table if not exists public.mj_secret (
  code text  primary key references public.mj_rooms(code) on delete cascade,
  s    jsonb not null
);
create table if not exists public.mj_hands (
  code    text   not null references public.mj_rooms(code) on delete cascade,
  seat    int    not null check (seat between 0 and 3),
  pid     text   not null,
  user_id uuid   not null references auth.users(id) on delete cascade,
  rev     int    not null,                            -- 跟 mj_rooms.rev 同一刻
  n       int    not null,                            -- 最後一件事的編號
  view    jsonb  not null,                            -- 整桌的現況（看不到的牌是 -1）
  ev      jsonb  not null,                            -- 最近的幾件事，畫面照著演
  until   bigint,                                     -- 等你吃碰胡等到什麼時候（毫秒）；沒在等你是 null
  primary key (code, seat)
);

alter table public.mj_rooms  enable row level security;
alter table public.mj_secret enable row level security;
alter table public.mj_hands  enable row level security;

drop policy if exists "登入的人讀得到房間" on public.mj_rooms;
create policy "登入的人讀得到房間" on public.mj_rooms for select to authenticated using (true);
drop policy if exists "只讀得到自己那一份" on public.mj_hands;
create policy "只讀得到自己那一份" on public.mj_hands for select to authenticated using (auth.uid() = user_id);

-- 推播要帶整列（0008 的教訓：列大過 2KB，沒改到的大欄位不會出現在推播裡）
alter table public.mj_rooms replica identity full;
alter table public.mj_hands replica identity full;

-- ── 讀：房間＋整副牌，一句 SELECT＝同一個快照。找不到房間回 null ──
create or replace function public.mj_load(p_code text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('room', to_jsonb(r),
           'secret', (select x.s from public.mj_secret x where x.code = r.code))
    from public.mj_rooms r
   where r.code = p_code
$$;

-- ── 寫：鎖 rev → 房間 → 整副牌 → 每個人那一份，同一個交易 ──
-- p_rev 對不上＝別人先寫了：回 null，一筆都不寫。
-- p_patch 只認下面列的欄位；沒給的保持原值。seen 只合併自己那一格，不整份覆寫。
-- p_secret：null＝這一步沒碰牌局。
-- p_hands ：null＝沒碰。否則是「現在該有的那幾列」[{seat, pid, n, view, ev, until}]：不在裡面的座位整列刪掉（離開的人）。
create or replace function public.mj_commit(
  p_code   text,
  p_rev    int,
  p_patch  jsonb,
  p_pid    text,
  p_now    bigint,
  p_secret jsonb,
  p_hands  jsonb
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_room jsonb;
  v_rev  int;
begin
  update public.mj_rooms r
     set (phase, host_pid, cfg, seats, ready, match) =
         (select x.phase, x.host_pid, x.cfg, x.seats, x.ready, x.match
            from jsonb_populate_record(r, p_patch) x),
         rev = r.rev + 1,
         updated_at = now(),
         seen = case when p_pid is null then r.seen else r.seen || jsonb_build_object(p_pid, p_now) end
   where r.code = p_code and r.rev = p_rev
  returning to_jsonb(r), r.rev into v_room, v_rev;

  if v_room is null then
    return null;
  end if;

  if p_secret is not null then
    insert into public.mj_secret (code, s) values (p_code, p_secret)
    on conflict (code) do update set s = excluded.s;
  end if;

  if p_hands is not null then
    delete from public.mj_hands h
     where h.code = p_code
       and h.seat not in (select (x ->> 'seat')::int from jsonb_array_elements(p_hands) x);
    -- user_id 在這裡查，不讓函式帶進來：帳號對照只有 players 一份
    insert into public.mj_hands (code, seat, pid, user_id, rev, n, view, ev, until)
    select p_code, x.seat, x.pid, p.user_id, v_rev, x.n, x.view, x.ev, x.until
      from jsonb_to_recordset(p_hands) as x(seat int, pid text, n int, view jsonb, ev jsonb, until bigint)
      join public.players p on p.pid::text = x.pid
     where p.user_id is not null
    on conflict (code, seat) do update
      set pid = excluded.pid, user_id = excluded.user_id, rev = excluded.rev, n = excluded.n,
          view = excluded.view, ev = excluded.ev, until = excluded.until;
  end if;

  return v_room;
end
$$;

-- ── 報到：只合併自己那一格，不動 rev；4 秒內報過就不寫（0007 的 game_seen 同一套）──
create or replace function public.mj_seen(p_code text, p_pid text, p_now bigint)
returns void
language sql
set search_path = ''
as $$
  update public.mj_rooms r
     set seen = r.seen || jsonb_build_object(p_pid, p_now)
   where r.code = p_code
     and coalesce((r.seen ->> p_pid)::numeric, 0) < p_now - 4000
$$;

-- ── 聊天（照 0009）──
create table if not exists public.mj_chat (
  id     bigint generated always as identity primary key,
  code   text        not null references public.mj_rooms(code) on delete cascade,
  match  int         not null default 1,
  pid    text        not null,
  name   text        not null,
  body   text        not null,
  at     timestamptz not null default now(),
  constraint mj_chat_body_len check (char_length(body) between 1 and 100 and btrim(body) <> '')
);
create index if not exists mj_chat_code_id on public.mj_chat (code, id);
alter table public.mj_chat enable row level security;

-- 你坐不坐在這一桌。security definer 的理由見 0009：players 沒有讀取規則，用瀏覽器的身分查永遠是空的。
create or replace function public.mj_seated(p_code text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.players p
      join public.mj_rooms r on r.code = p_code
     where p.user_id = auth.uid()
       and exists (
         select 1 from jsonb_array_elements(r.seats) s
          where s ->> 'pid' = p.pid::text and s ->> 'kind' = 'human'
       )
  )
$$;
drop policy if exists "坐在這桌的人讀得到" on public.mj_chat;
create policy "坐在這桌的人讀得到" on public.mj_chat for select to authenticated using (public.mj_seated(code));

-- 說一句：最近 5 秒已經講了 4 句就不收，回 null。鎖的理由見 0009。
create or replace function public.mj_say(p_code text, p_pid text, p_name text, p_body text, p_match int)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row public.mj_chat;
begin
  perform pg_advisory_xact_lock(hashtext('mj_chat:' || p_code || ':' || p_pid));
  if (select count(*) from public.mj_chat c
       where c.code = p_code and c.pid = p_pid and c.at > clock_timestamp() - interval '5 seconds') >= 4 then
    return null;
  end if;
  insert into public.mj_chat (code, match, pid, name, body, at)
  values (p_code, p_match, p_pid, p_name, p_body, clock_timestamp())
  returning * into v_row;
  return to_jsonb(v_row);
end
$$;
-- 某一句之後的話，由舊到新，最多回最新的 p_limit 句
create or replace function public.mj_since(p_code text, p_after bigint, p_limit int)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]'::jsonb)
    from (
      select c.* from public.mj_chat c
       where c.code = p_code and c.id > p_after
       order by c.id desc
       limit greatest(1, least(p_limit, 200))
    ) x
$$;

-- ── 戰績：一場打完，兩個真人以上，每個有帳號的座位一列 ──
create table if not exists public.mj_results (
  id          bigint generated always as identity primary key,
  user_id     uuid        not null references auth.users(id) on delete cascade,
  code        text        not null,
  match       int         not null,
  finished_at timestamptz not null default now(),
  score       int         not null,
  rank        int         not null,                   -- 1＝第一名；同分同名次
  hands       int         not null,                   -- 這一場打了幾局
  wins        int         not null,                   -- 胡幾次（含自摸）
  zimo        int         not null,
  guns        int         not null,                   -- 放槍幾次
  opponents   jsonb       not null default '[]'::jsonb
);
alter table public.mj_results enable row level security;
drop policy if exists "讀自己的戰績" on public.mj_results;
create policy "讀自己的戰績" on public.mj_results for select to authenticated using (auth.uid() = user_id);
create unique index if not exists mj_results_once on public.mj_results (code, user_id, match);
create index if not exists mj_results_recent on public.mj_results (user_id, finished_at desc);

-- ── 權限 ──
-- Supabase 預設讓 anon／authenticated 讀寫新建的表、執行新建的函式，全部收回來再一個一個給
revoke all on public.mj_rooms, public.mj_hands, public.mj_secret, public.mj_chat, public.mj_results from public, anon, authenticated;
grant select on public.mj_rooms, public.mj_hands, public.mj_chat, public.mj_results to authenticated;
grant all on public.mj_rooms, public.mj_hands, public.mj_secret, public.mj_chat, public.mj_results to service_role;
revoke all on function public.mj_load(text) from public, anon, authenticated;
revoke all on function public.mj_commit(text, int, jsonb, text, bigint, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.mj_seen(text, text, bigint) from public, anon, authenticated;
revoke all on function public.mj_say(text, text, text, text, int) from public, anon, authenticated;
revoke all on function public.mj_since(text, bigint, int) from public, anon, authenticated;
revoke all on function public.mj_seated(text) from public, anon, authenticated;
grant execute on function public.mj_load(text) to service_role;
grant execute on function public.mj_commit(text, int, jsonb, text, bigint, jsonb, jsonb) to service_role;
grant execute on function public.mj_seen(text, text, bigint) to service_role;
grant execute on function public.mj_say(text, text, text, text, int) to service_role;
grant execute on function public.mj_since(text, bigint, int) to service_role;
grant execute on function public.mj_seated(text) to authenticated, service_role;      -- 讀取規則用你的身分執行它

-- ── 推播：房間、自己那一份、聊天。重跑這支不會報「已經在裡面」 ──
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['mj_rooms', 'mj_hands', 'mj_chat'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end
$$;

notify pgrst, 'reload schema';
