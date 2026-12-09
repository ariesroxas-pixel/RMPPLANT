-- Login page: "Quick select account" list, and signing in with a username.
--
-- The username is the part of the sign-in email before the @ (aries.roxas@... → aries.roxas).
-- Anyone who opens the login page sees the active users' names and positions (that is the
-- point of the quick-select list); emails are only resolved one username at a time.

create or replace function public.login_accounts()
returns table (display_name text, "position" text, roles text[], username text)
language sql stable security definer set search_path = public as $$
  select p.display_name, p.position, p.roles, lower(split_part(p.email, '@', 1))
    from public.profiles p
   where p.active
   order by case
              when 'manager' = any (p.roles) then 1
              when 'inventoryController' = any (p.roles) then 2
              when 'staff' = any (p.roles) then 3
              when 'auditor' = any (p.roles) then 4
              else 5
            end,
            p.display_name
   limit 30;
$$;

-- The email to sign in with for a username; null when no single active user has it.
create or replace function public.login_email(p_username text)
returns text
language sql stable security definer set search_path = public as $$
  select case when count(*) = 1 then min(p.email) end
    from public.profiles p
   where p.active
     and lower(split_part(p.email, '@', 1)) = lower(trim(coalesce(p_username, '')));
$$;

revoke execute on function public.login_accounts() from public;
revoke execute on function public.login_email(text) from public;
grant execute on function public.login_accounts() to anon, authenticated;
grant execute on function public.login_email(text) to anon, authenticated;

-- Positions shown under each name, as given by the plant (only where none is set yet).
update public.profiles p
   set position = v.position, updated_at = now()
  from (values
    ('aries roxas', 'Inventory Management Head'),
    ('erwin escauriaga', 'Inventory Controller (RMP)'),
    ('alberto dela cruz', 'MIC Staff'),
    ('carmela agustin', 'MIC Staff'),
    ('mike renzel lopez', 'Inventory Accuracy Specialist')
  ) as v(name, position)
 where lower(trim(p.display_name)) = v.name
   and p.position = '';
