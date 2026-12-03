# Supabase setup — NARIUS By Abhinash

Project: `zytmizxkqrwgkaaqauop` (region `ap-south-1`)

The app uses **Supabase Auth** (email + password). The login screen shows a plain
**Admin ID**; the browser maps it to an internal email:

```
Admin ID:  abhinash
Auth email: abhinash@narius.local
```

Only the **publishable** key is shipped to the browser. Passwords are hashed and
verified by Supabase Auth — never in JavaScript, HTML or git.

## Create or reset the admin

1. Supabase Dashboard → **Authentication → Users → Add user**.
2. Email: `<admin-id>@narius.local` (e.g. `abhinash@narius.local`).
3. Set a strong password and tick **Auto Confirm User**.
4. Copy the new user's UUID.
5. In **SQL Editor**, link the profile row:

```sql
insert into public.users (id, username, password_hash, role)
values ('<auth-user-uuid>', 'abhinash', '!', 'owner')
on conflict (id) do update
  set username = excluded.username,
      role = excluded.role;
```

`password_hash` is a legacy column and is not used for authentication. The value
`!` can never match a bcrypt hash.

## Rotate the password

Dashboard → Authentication → Users → select the user → **Reset password**, or use
the app's **Settings → Change password** form while signed in.

## Rotate the Admin ID

1. Create a new Auth user with the new `<id>@narius.local`.
2. Update the `users` row to the new UUID (and `user_id` on business tables if you
   ever have more than one account).
3. Delete the old Auth user.

## Keys

| Key | Where it belongs |
|---|---|
| `sb_publishable_…` | Browser (`js/supabase-client.js`) — safe with RLS |
| `sb_secret_…` / `service_role` | Server-side only. **Never commit or ship.** |

## Row Level Security

RLS is enabled on every table and every policy keys off `auth.uid()`. Do not
disable it to work around an error; fix the query or the policy instead.
