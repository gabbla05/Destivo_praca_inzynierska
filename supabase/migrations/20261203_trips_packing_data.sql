-- Destivo: synchronizacja listy pakowania między urządzeniami.
-- Uruchomienie: Supabase -> SQL Editor -> wklej całość -> Run. Skrypt można uruchomić wielokrotnie.
-- WAŻNE: uruchom go PRZED zainstalowaniem nowej wersji aplikacji.

-- Lista pakowania podróży (JSON z pozycjami, zaznaczeniami i datą ostatniej zmiany)
alter table public.trips
  add column if not exists packing_data text;

-- Odświeżenie schematu w API (bez tego nowa kolumna bywa widoczna dopiero po chwili)
notify pgrst, 'reload schema';
