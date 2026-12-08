-- Modo do app (Full / Standard) guardado no perfil. Rodar uma vez no Supabase (SQL editor).
-- O código tolera a coluna ainda não existir (cai em 'full'), então pode ser aplicada depois do deploy.
alter table public.profiles
  add column if not exists app_mode text not null default 'full'
  check (app_mode in ('full', 'standard'));
