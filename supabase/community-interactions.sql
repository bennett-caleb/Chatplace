begin;

alter table public.profiles
  add column if not exists bio text not null default '' check (char_length(bio) <= 280);
revoke update (bio) on public.profiles from anon, authenticated;
grant update (bio) on public.profiles to authenticated;

create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  event_type text not null,
  message text not null check (char_length(message) between 1 and 500),
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists notifications_recipient_created_idx
  on public.notifications (recipient_id, created_at desc);
alter table public.notifications enable row level security;
drop policy if exists "Members read own notifications" on public.notifications;
create policy "Members read own notifications" on public.notifications
  for select to authenticated
  using (recipient_id = (select auth.uid()) and public.is_current_user_active());
revoke all on public.notifications from public, anon, authenticated;
grant select on public.notifications to authenticated;

create or replace function public.mark_notifications_read()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  updated_count integer;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  update public.notifications
    set read_at = now()
    where recipient_id = (select auth.uid()) and read_at is null;
  get diagnostics updated_count = row_count;
  return updated_count;
end
$$;

create or replace function public.notify_moderation_action()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  notification_text text;
begin
  notification_text := case new.action
    when 'warn' then 'You received a staff warning: ' || new.reason
    when 'mute' then 'A staff member muted you: ' || new.reason
    when 'ban' then 'A staff member banned your account: ' || new.reason
    when 'terminate' then 'A staff member terminated your account: ' || new.reason
    when 'unmute' then 'Your mute was removed: ' || new.reason
    when 'unban' then 'Your ban was removed: ' || new.reason
    when 'rank' then 'Your rank was updated: ' || new.reason
    else 'A staff member took action on your account.'
  end;
  insert into public.notifications (recipient_id, event_type, message)
    values (new.target_id, 'moderation', left(notification_text, 500));
  return new;
end
$$;
drop trigger if exists moderation_action_notification on public.moderation_actions;
create trigger moderation_action_notification
  after insert on public.moderation_actions
  for each row execute function public.notify_moderation_action();

create or replace function public.notify_rank_application()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'Pending' and new.status in ('Approved', 'Declined') then
    insert into public.notifications (recipient_id, event_type, message)
      values (
        new.applicant_id,
        'application',
        'Your application for ' || new.desired_rank || ' was ' || lower(new.status) || '.'
      );
  end if;
  return new;
end
$$;
drop trigger if exists rank_application_notification on public.rank_applications;
create trigger rank_application_notification
  after update of status on public.rank_applications
  for each row execute function public.notify_rank_application();

create or replace function public.delete_chat_message(message_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  message_author uuid;
  author_rank integer;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  select author_id into message_author
    from public.messages
    where id = message_id
    for update;
  if not found then raise exception 'Message not found.'; end if;
  if message_author <> (select auth.uid()) then
    select public.rank_level(rank) into author_rank
      from public.profiles where id = message_author;
    if public.current_rank_level() < public.rank_level('Moderator')
       or public.current_rank_level() <= coalesce(author_rank, -1) then
      raise exception 'You cannot delete this message.' using errcode = '42501';
    end if;
  end if;
  delete from public.messages where id = message_id;
end
$$;

create table if not exists public.tycoon_businesses (
  id text primary key,
  name text not null,
  description text not null,
  icon text not null,
  base_cost integer not null check (base_cost > 0),
  income_per_second integer not null check (income_per_second > 0),
  active boolean not null default true
);
create table if not exists public.tycoon_businesses_owned (
  user_id uuid not null references public.profiles(id) on delete cascade,
  business_id text not null references public.tycoon_businesses(id),
  quantity integer not null default 0 check (quantity between 0 and 100),
  primary key (user_id, business_id)
);
alter table public.tycoon_businesses enable row level security;
alter table public.tycoon_businesses_owned enable row level security;
drop policy if exists "Members read active Tycoon businesses" on public.tycoon_businesses;
create policy "Members read active Tycoon businesses" on public.tycoon_businesses
  for select to authenticated using (active and public.is_current_user_active());
revoke all on public.tycoon_businesses, public.tycoon_businesses_owned from public, anon, authenticated;
grant select on public.tycoon_businesses to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'notifications'
     ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end
$$;

insert into public.tycoon_businesses (id, name, description, icon, base_cost, income_per_second) values
  ('lemonade-stand', 'Lemonade Stand', 'A refreshing first step.', '🍋', 15, 1),
  ('paper-route', 'Paper Route', 'Deliver the news before breakfast.', '📰', 45, 2),
  ('dog-walking', 'Dog Walking', 'Happy dogs, steady earnings.', '🐕', 120, 4),
  ('yard-care', 'Yard Care', 'Keep the neighborhood looking sharp.', '🌱', 300, 6),
  ('snack-cart', 'Snack Cart', 'A little cart with a big appetite.', '🥨', 700, 9),
  ('car-wash', 'Car Wash', 'Sparkling cars roll in all day.', '🚗', 1500, 13),
  ('flower-shop', 'Flower Shop', 'Bouquets for every occasion.', '💐', 3200, 18),
  ('coffee-kiosk', 'Coffee Kiosk', 'Fuel the morning rush.', '☕', 6500, 25),
  ('bike-repair', 'Bike Repair', 'Two wheels, one good business.', '🚲', 12000, 34),
  ('pizza-place', 'Pizza Place', 'The neighborhood favorite.', '🍕', 22000, 45),
  ('bookshop', 'Bookshop', 'Stories bring in loyal customers.', '📚', 40000, 60),
  ('arcade', 'Arcade', 'Keep the high scores coming.', '🕹️', 70000, 80),
  ('ice-cream-parlor', 'Ice Cream Parlor', 'Scoops of sweet profit.', '🍦', 120000, 105),
  ('food-truck', 'Food Truck', 'Take your menu on the road.', '🚚', 200000, 140),
  ('record-store', 'Record Store', 'Good music never goes out of style.', '🎵', 320000, 180),
  ('boutique', 'Boutique', 'A little style goes a long way.', '👗', 500000, 230),
  ('movie-theater', 'Movie Theater', 'Big screens and bigger crowds.', '🎬', 800000, 290),
  ('bowling-alley', 'Bowling Alley', 'Strike up a steady income.', '🎳', 1200000, 360),
  ('diner', 'Diner', 'Open late and serve everyone.', '🍳', 1800000, 440),
  ('hotel', 'Hotel', 'Give travelers a place to stay.', '🏨', 2600000, 540),
  ('water-park', 'Water Park', 'A splashy summer destination.', '🌊', 3800000, 650),
  ('music-venue', 'Music Venue', 'The hottest acts play here.', '🎤', 5500000, 780),
  ('tech-startup', 'Tech Startup', 'Small team, big ideas.', '💻', 8000000, 930),
  ('shipping-company', 'Shipping Company', 'Packages reach every doorstep.', '📦', 11500000, 1100),
  ('ski-resort', 'Ski Resort', 'Snowy slopes bring seasonal crowds.', '⛷️', 16000000, 1300),
  ('aquarium', 'Aquarium', 'An underwater world to explore.', '🐠', 23000000, 1550),
  ('theme-park', 'Theme Park', 'Thrills that keep visitors coming back.', '🎢', 33000000, 1850),
  ('film-studio', 'Film Studio', 'Make the next box-office hit.', '🎥', 47000000, 2200),
  ('robotics-lab', 'Robotics Lab', 'Build tomorrow one robot at a time.', '🤖', 67000000, 2600),
  ('solar-farm', 'Solar Farm', 'Clean energy powers the future.', '☀️', 95000000, 3100),
  ('space-tourism', 'Space Tourism', 'Take customers beyond the clouds.', '🚀', 135000000, 3700),
  ('underwater-hotel', 'Underwater Hotel', 'A room with a spectacular view.', '🪸', 190000000, 4400),
  ('moon-resort', 'Moon Resort', 'A vacation destination out of this world.', '🌙', 270000000, 5200),
  ('asteroid-mining', 'Asteroid Mining', 'Bring rare resources back home.', '☄️', 380000000, 6100),
  ('orbital-factory', 'Orbital Factory', 'Manufacture above the atmosphere.', '🛰️', 540000000, 7200),
  ('mars-colony', 'Mars Colony', 'Build a thriving red-planet town.', '🔴', 760000000, 8500),
  ('quantum-computing', 'Quantum Computing', 'Solve tomorrow’s hardest problems.', '⚛️', 1000000000, 10000),
  ('climate-engineering', 'Climate Engineering', 'Help restore a healthy planet.', '🌍', 1300000000, 12000),
  ('orbital-elevator', 'Orbital Elevator', 'A direct ride to the stars.', '🏗️', 1650000000, 14500),
  ('fusion-power', 'Fusion Power', 'Nearly limitless clean energy.', '⚡', 2000000000, 17500),
  ('lunar-shipyard', 'Lunar Shipyard', 'Build ships on the far side of the moon.', '🛠️', 1100000000, 21000),
  ('comet-express', 'Comet Express', 'Fast interplanetary deliveries.', '🌠', 1200000000, 25000),
  ('planetary-network', 'Planetary Network', 'Connect every world in the system.', '📡', 1300000000, 29500),
  ('terraforming-firm', 'Terraforming Firm', 'Make new worlds feel like home.', '🪐', 1400000000, 34500),
  ('starship-fleet', 'Starship Fleet', 'A fleet serving the whole galaxy.', '🛸', 1500000000, 40000),
  ('dyson-collective', 'Dyson Collective', 'Gather the power of a star.', '🌟', 1600000000, 46000),
  ('galactic-market', 'Galactic Market', 'A bustling marketplace across worlds.', '🌌', 1700000000, 52000),
  ('nebula-harvest', 'Nebula Harvest', 'Gather rare matter from glowing clouds.', '💫', 1800000000, 59000),
  ('stellar-foundry', 'Stellar Foundry', 'Forge the materials of the future.', '🔥', 1900000000, 67000),
  ('interstellar-trade', 'Interstellar Trade', 'Trade routes that span the stars.', '🌐', 2000000000, 76000)
on conflict (id) do nothing;

insert into public.shop_items
  (id, name, description, category, price, currency, icon, effect_type, effect_value)
values
  ('kind-heart-tag', 'Kind heart', 'Make every chat a little kinder.', 'Tags', 90, 'coins', '💗', 'tag', 'Kind heart'),
  ('bookworm-tag', 'Bookworm', 'Always carrying another story.', 'Tags', 110, 'coins', '📚', 'tag', 'Bookworm'),
  ('gamer-tag', 'Gamer', 'Here for one more round.', 'Tags', 125, 'coins', '🎮', 'tag', 'Gamer'),
  ('artist-tag', 'Artist', 'Making the world more colorful.', 'Tags', 125, 'coins', '🎨', 'tag', 'Artist'),
  ('music-lover-tag', 'Music lover', 'Every moment needs a soundtrack.', 'Tags', 140, 'chatpoints', '🎵', 'tag', 'Music lover'),
  ('pet-pal-tag', 'Pet pal', 'Best friends have paws.', 'Tags', 115, 'coins', '🐾', 'tag', 'Pet pal'),
  ('space-fan-tag', 'Space fan', 'Head in the stars.', 'Tags', 160, 'coins', '🪐', 'tag', 'Space fan'),
  ('meme-lord-tag', 'Meme lord', 'Keeping the group chat laughing.', 'Tags', 180, 'chatpoints', '😎', 'tag', 'Meme lord'),
  ('helper-tag', 'Helpful', 'A friendly hand when you need one.', 'Tags', 180, 'coins', '🤝', 'tag', 'Helpful'),
  ('chill-vibes-tag', 'Chill vibes', 'Relax and enjoy the conversation.', 'Tags', 100, 'coins', '🌿', 'tag', 'Chill vibes'),
  ('team-player-tag', 'Team player', 'Better together.', 'Tags', 155, 'chatpoints', '🧩', 'tag', 'Team player'),
  ('chat-champion-title', 'Chat Champion', 'A champion of good conversation.', 'Titles', 275, 'coins', '🏆', 'title', 'Chat Champion'),
  ('kindness-keeper-title', 'Kindness Keeper', 'Always making room for others.', 'Titles', 240, 'coins', '💛', 'title', 'Kindness Keeper'),
  ('veteran-title', 'Chat Veteran', 'A familiar face around the community.', 'Titles', 12, 'gems', '🎖️', 'title', 'Chat Veteran'),
  ('conversation-pro-title', 'Conversation Pro', 'You always know what to say.', 'Titles', 310, 'coins', '💬', 'title', 'Conversation Pro'),
  ('cosmic-explorer-title', 'Cosmic Explorer', 'Exploring every corner of the galaxy.', 'Titles', 16, 'gems', '🚀', 'title', 'Cosmic Explorer'),
  ('brainy-bunch-title', 'Big Brain', 'Ideas for days.', 'Titles', 220, 'coins', '🧠', 'title', 'Big Brain'),
  ('speed-typer-title', 'Speed Typer', 'Fast fingers, friendly messages.', 'Titles', 260, 'coins', '⌨️', 'title', 'Speed Typer'),
  ('creative-soul-title', 'Creative Soul', 'Always making something wonderful.', 'Titles', 280, 'chatpoints', '✨', 'title', 'Creative Soul'),
  ('good-friend-title', 'Good Friend', 'Someone everyone is glad to see.', 'Titles', 300, 'coins', '🫶', 'title', 'Good Friend'),
  ('comet-chaser-title', 'Comet Chaser', 'A little sparkle goes a long way.', 'Titles', 18, 'gems', '☄️', 'title', 'Comet Chaser'),
  ('social-butterfly-title', 'Social Butterfly', 'Making friends in every channel.', 'Titles', 325, 'coins', '🦋', 'title', 'Social Butterfly'),
  ('red-name', 'Crimson', 'A bold, bright red name color.', 'Name colors', 7, 'gems', 'Aa', 'color', '#ff6b6b'),
  ('orange-name', 'Ember orange', 'A warm orange name color.', 'Name colors', 7, 'gems', 'Aa', 'color', '#ff9f43'),
  ('sunset-name', 'Sunset gold', 'A golden sunset for your name.', 'Name colors', 7, 'gems', 'Aa', 'color', '#ffd166'),
  ('sky-name', 'Clear sky', 'A bright blue name color.', 'Name colors', 7, 'gems', 'Aa', 'color', '#70a1ff'),
  ('cyan-name', 'Electric cyan', 'A crisp cyan name color.', 'Name colors', 8, 'gems', 'Aa', 'color', '#4ddde0'),
  ('teal-name', 'Deep teal', 'A cool teal name color.', 'Name colors', 130, 'coins', 'Aa', 'color', '#2ec4b6'),
  ('pink-name', 'Bubblegum', 'A playful pink name color.', 'Name colors', 8, 'gems', 'Aa', 'color', '#ff70a6'),
  ('magenta-name', 'Magenta pop', 'A bright pop of magenta.', 'Name colors', 8, 'gems', 'Aa', 'color', '#d980fa'),
  ('lime-name', 'Lime spark', 'A lively lime-green name color.', 'Name colors', 140, 'coins', 'Aa', 'color', '#a8e063'),
  ('ice-name-color', 'Glacier blue', 'A cool, frosty blue name color.', 'Name colors', 150, 'coins', 'Aa', 'color', '#9bf6ff'),
  ('coral-name', 'Coral reef', 'A warm coral name color.', 'Name colors', 8, 'gems', 'Aa', 'color', '#ff8066'),
  ('fire', 'Fire', 'A fiery glow for your display name.', 'Name effects', 15, 'gems', '🔥', 'effect', 'Fire'),
  ('glitch', 'Glitch', 'A digital glitch effect for your name.', 'Name effects', 18, 'gems', '⚡', 'effect', 'Glitch'),
  ('neon-pulse', 'Neon pulse', 'A bright, pulsing neon glow.', 'Name effects', 200, 'coins', '💡', 'effect', 'Neon pulse'),
  ('ice', 'Ice', 'A crisp icy glow for your name.', 'Name effects', 180, 'coins', '❄️', 'effect', 'Ice'),
  ('toxic', 'Toxic', 'A vivid green radioactive glow.', 'Name effects', 18, 'gems', '☢️', 'effect', 'Toxic'),
  ('electric', 'Electric', 'A crackling electric glow.', 'Name effects', 18, 'gems', '⚡', 'effect', 'Electric'),
  ('shadow', 'Shadow', 'A mysterious dark aura.', 'Name effects', 220, 'coins', '🌑', 'effect', 'Shadow'),
  ('rainbow', 'Rainbow', 'A colorful shifting glow.', 'Name effects', 22, 'gems', '🌈', 'effect', 'Rainbow')
on conflict (id) do nothing;

create or replace function public.settle_tycoon_income(player_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  elapsed_seconds integer;
  income_rate bigint;
  current_coins integer;
  reward integer;
begin
  select * into state from public.tycoon_states where user_id = player_id for update;
  if not found then raise exception 'Tycoon account not found.'; end if;
  select coins into current_coins
    from public.profiles where id = player_id and status = 'active' for update;
  if not found then raise exception 'An active account is required.' using errcode = '42501'; end if;
  elapsed_seconds := least(18000, greatest(0, floor(extract(epoch from (now() - state.last_claim_at)))::integer));
  if elapsed_seconds < 1 then return 0; end if;
  select least(
    100000::bigint,
    1 + state.upgrade_level + coalesce(sum(b.income_per_second::bigint * o.quantity), 0)
  ) into income_rate
    from public.tycoon_businesses_owned o
    join public.tycoon_businesses b on b.id = o.business_id and b.active
    where o.user_id = player_id;
  reward := least(elapsed_seconds::bigint * income_rate, 2147483647::bigint - current_coins)::integer;
  update public.tycoon_states set last_claim_at = now() where user_id = player_id;
  if reward > 0 then
    update public.profiles set coins = coins + reward where id = player_id;
    perform public.add_tycoon_experience(player_id, greatest(1, reward / 10));
  end if;
  return reward;
end
$$;

create or replace function public.get_tycoon_status()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  elapsed_seconds integer;
  boss_level integer;
  boss_title text;
  title_text text;
  damage integer;
  boss_health integer;
  business_income bigint;
  total_income bigint;
  current_coins integer;
  claim_amount bigint;
  business_list jsonb;
  boss_names text[] := array[
    'Slime King', 'Clockwork Ogre', 'Tax Dragon', 'Void Titan', 'Crystal Hydra',
    'Cinder Golem', 'Frost Wyrm', 'Storm Colossus', 'Iron Monarch', 'Dread Kraken',
    'Ember Phoenix', 'Bone Emperor', 'Sand Devourer', 'Thorn Behemoth', 'Thunder Roc',
    'Plague Alchemist', 'Shadow Stag', 'Magma Tyrant', 'Abyss Watcher', 'Rune Devourer',
    'Star Eater', 'Glacier Queen', 'Rift Stalker', 'Ancient Machine', 'Blood Moon Beast',
    'Tempest Sovereign', 'Hollow King', 'Infernal Judge', 'World Serpent', 'Astral Devourer',
    'Chrono Warden', 'Nightmare Architect', 'Celestial Dragon', 'Dusk Leviathan', 'Titan of Ruin',
    'Eternal Phoenix', 'Crownless God', 'The Last Colossus', 'Worldbreaker', 'The Final Boss'
  ];
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states where user_id = (select auth.uid());
  select coins into current_coins
    from public.profiles where id = (select auth.uid());
  select coalesce(sum(b.income_per_second::bigint * o.quantity), 0)
    into business_income
    from public.tycoon_businesses_owned o
    join public.tycoon_businesses b on b.id = o.business_id and b.active
    where o.user_id = (select auth.uid());
  total_income := least(100000::bigint, 1 + state.upgrade_level + business_income);
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id,
      'name', b.name,
      'description', b.description,
      'icon', b.icon,
      'income_per_second', b.income_per_second,
      'owned', coalesce(o.quantity, 0),
      'next_cost', b.base_cost::bigint * (coalesce(o.quantity, 0) + 1) * (coalesce(o.quantity, 0) + 1)
    ) order by b.base_cost), '[]'::jsonb)
    into business_list
    from public.tycoon_businesses b
    left join public.tycoon_businesses_owned o
      on o.business_id = b.id and o.user_id = (select auth.uid())
    where b.active;
  elapsed_seconds := least(18000, greatest(0, floor(extract(epoch from (now() - state.last_claim_at)))::integer));
  claim_amount := least(elapsed_seconds::bigint * total_income, 2147483647::bigint - current_coins);
  boss_level := least(40, state.boss_wins / 3 + 1);
  boss_title := boss_names[boss_level];
  title_text := case
    when state.level >= 50 then 'Coin Legend'
    when state.level >= 25 then 'Boss Breaker'
    when state.level >= 10 then 'Tycoon'
    when state.level >= 5 then 'Shop Owner'
    else 'Shop Rookie'
  end;
  damage := 50 + state.damage_level * 25 + (state.level - 1) * 5;
  boss_health := 150 + boss_level * 75;
  return jsonb_build_object(
    'upgrade_level', state.upgrade_level,
    'damage_level', state.damage_level,
    'luck_level', state.luck_level,
    'reward_level', state.reward_level,
    'level', state.level,
    'experience', state.experience,
    'xp_to_next_level', case when state.level >= 100 then 0 else state.level * 100 end,
    'title', title_text,
    'boss_wins', state.boss_wins,
    'last_claim_at', state.last_claim_at,
    'claim_amount', claim_amount,
    'income_per_second', total_income,
    'upgrade_cost', 50 * (state.upgrade_level + 1) * (state.upgrade_level + 1),
    'damage_upgrade_cost', 80 * (state.damage_level + 1) * (state.damage_level + 1),
    'luck_upgrade_cost', 100 * (state.luck_level + 1) * (state.luck_level + 1),
    'reward_upgrade_cost', 120 * (state.reward_level + 1) * (state.reward_level + 1),
    'luck_bonus', round(state.luck_level * 1.5, 1),
    'reward_bonus', state.reward_level * 10,
    'damage', damage,
    'boss_level', boss_level,
    'boss_name', boss_title,
    'boss_health', boss_health,
    'boss_reward', round(least(10000, 100 + boss_level * 85) * (1 + state.reward_level * 0.1)),
    'boss_ready_at', state.last_boss_at + interval '30 minutes',
    'businesses', business_list
  );
end
$$;

create or replace function public.buy_tycoon_business(business_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  business public.tycoon_businesses%rowtype;
  owned_quantity integer;
  price bigint;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  perform public.settle_tycoon_income((select auth.uid()));
  select * into business from public.tycoon_businesses
    where id = business_key and active;
  if not found then raise exception 'This business is not available.'; end if;
  select quantity into owned_quantity
    from public.tycoon_businesses_owned
    where user_id = (select auth.uid()) and business_id = business_key
    for update;
  owned_quantity := coalesce(owned_quantity, 0);
  if owned_quantity >= 100 then raise exception 'You already own the maximum number of this business.'; end if;
  price := business.base_cost::bigint * (owned_quantity + 1) * (owned_quantity + 1);
  update public.profiles set coins = coins - price
    where id = (select auth.uid()) and status = 'active' and coins >= price;
  if not found then raise exception 'You do not have enough coins.'; end if;
  insert into public.tycoon_businesses_owned (user_id, business_id, quantity)
    values ((select auth.uid()), business_key, owned_quantity + 1)
    on conflict (user_id, business_id) do update set quantity = excluded.quantity;
  perform public.add_tycoon_experience((select auth.uid()), greatest(1, (price / 100)::integer));
  return owned_quantity + 1;
end
$$;

create or replace function public.fight_tycoon_boss()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  boss_level integer;
  boss_title text;
  boss_names text[] := array[
    'Slime King', 'Clockwork Ogre', 'Tax Dragon', 'Void Titan', 'Crystal Hydra',
    'Cinder Golem', 'Frost Wyrm', 'Storm Colossus', 'Iron Monarch', 'Dread Kraken',
    'Ember Phoenix', 'Bone Emperor', 'Sand Devourer', 'Thorn Behemoth', 'Thunder Roc',
    'Plague Alchemist', 'Shadow Stag', 'Magma Tyrant', 'Abyss Watcher', 'Rune Devourer',
    'Star Eater', 'Glacier Queen', 'Rift Stalker', 'Ancient Machine', 'Blood Moon Beast',
    'Tempest Sovereign', 'Hollow King', 'Infernal Judge', 'World Serpent', 'Astral Devourer',
    'Chrono Warden', 'Nightmare Architect', 'Celestial Dragon', 'Dusk Leviathan', 'Titan of Ruin',
    'Eternal Phoenix', 'Crownless God', 'The Last Colossus', 'Worldbreaker', 'The Final Boss'
  ];
  damage integer;
  boss_health integer;
  win_chance numeric;
  reward integer;
  defeated boolean;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states
    where user_id = (select auth.uid()) for update;
  if state.last_boss_at is not null and state.last_boss_at > now() - interval '30 minutes' then
    raise exception 'Your next boss fight is not ready yet.';
  end if;
  boss_level := least(40, state.boss_wins / 3 + 1);
  boss_title := boss_names[boss_level];
  damage := 50 + state.damage_level * 25 + (state.level - 1) * 5;
  boss_health := 150 + boss_level * 75;
  win_chance := greatest(0.1, least(0.9, damage::numeric / boss_health + state.luck_level * 0.015));
  reward := round(least(10000, 100 + boss_level * 85) * (1 + state.reward_level * 0.1));
  defeated := random() < win_chance;
  update public.tycoon_states set
    boss_wins = boss_wins + case when defeated then 1 else 0 end,
    last_boss_at = now()
    where user_id = (select auth.uid());
  if defeated then
    update public.profiles
      set coins = least(2147483647::bigint, coins::bigint + reward)::integer
      where id = (select auth.uid()) and status = 'active';
    if not found then raise exception 'An active account is required.' using errcode = '42501'; end if;
  end if;
  perform public.add_tycoon_experience(
    (select auth.uid()),
    case when defeated then 40 + boss_level * 25 else 8 + boss_level * 3 end
  );
  return jsonb_build_object(
    'won', defeated,
    'reward', case when defeated then reward else 0 end,
    'damage', damage,
    'boss_health', boss_health,
    'boss_name', boss_title,
    'boss_level', boss_level,
    'next_boss_at', now() + interval '30 minutes'
  );
end
$$;

revoke all on function public.mark_notifications_read() from public, anon;
revoke all on function public.notify_moderation_action() from public, anon, authenticated;
revoke all on function public.notify_rank_application() from public, anon, authenticated;
revoke all on function public.delete_chat_message(bigint) from public, anon;
revoke all on function public.settle_tycoon_income(uuid) from public, anon, authenticated;
revoke all on function public.get_tycoon_status() from public, anon;
revoke all on function public.buy_tycoon_business(text) from public, anon;
grant execute on function public.mark_notifications_read() to authenticated;
grant execute on function public.delete_chat_message(bigint) to authenticated;
grant execute on function public.get_tycoon_status() to authenticated;
grant execute on function public.buy_tycoon_business(text) to authenticated;
revoke all on function public.fight_tycoon_boss() from public, anon;
grant execute on function public.fight_tycoon_boss() to authenticated;

commit;
