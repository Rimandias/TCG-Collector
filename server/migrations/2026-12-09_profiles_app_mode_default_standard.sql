-- Padrão do app passa a ser Standard para contas novas. Contas existentes não são alteradas.
alter table public.profiles alter column app_mode set default 'standard';
