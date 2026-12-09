# Destivo

Aplikacja mobilna na system Android wspomagająca planowanie podróży. Projekt powstał w ramach pracy inżynierskiej na Wydziale Informatyki i Telekomunikacji Politechniki Krakowskiej.

Użytkownik raz podaje dane o wyjeździe, a aplikacja wykorzystuje je w kolejnych modułach: w planie dnia, przy układaniu trasy zwiedzania, przy liście rzeczy do spakowania i w trakcie samej podróży.

## Funkcje

- propozycje wyjazdów dobierane na podstawie położenia użytkownika i prognozy pogody
- kreator podróży w czterech krokach: cel, transport, nocleg i atrakcje
- plan podróży z podziałem na dni
- optymalizacja kolejności zwiedzania na podstawie rzeczywistych czasów przejścia i przejazdu z serwerów OSRM (do 13 punktów algorytm Helda-Karpa, powyżej metody heurystyczne)
- lista rzeczy do spakowania dopasowana do pogody, środka transportu i długości wyjazdu
- sejf na dokumenty podróży, szyfrowany algorytmem AES-256-GCM i chroniony kodem PIN
- odczyt kodu QR z biletu i powiadomienie przed odjazdem
- plan podróży zapisywany jako PDF do użytku bez dostępu do internetu
- tryb gościa, który nie wymaga zakładania konta

## Technologie

- React Native 0.81, Expo SDK 54, TypeScript
- Zustand (stan aplikacji), SQLite przez PowerSync (lokalna baza danych)
- Supabase: logowanie, baza PostgreSQL i funkcje Edge Functions
- Google Places i Google Maps, OpenWeatherMap, Open-Meteo, OSRM
- Jest i React Native Testing Library (testy)

## Uruchomienie

Wymagania: Node.js 20 lub nowszy, Android Studio z Android SDK albo telefon z Androidem, projekt w Supabase oraz klucze do usług Google i OpenWeatherMap.

```bash
npm install
cp .env.example .env      # uzupełnić wartości kluczy
npm run check:env         # sprawdzenie kluczy
npx expo run:android      # build natywny i uruchomienie na Androidzie
```

Klucz `EXPO_PUBLIC_GOOGLE_API_KEY` jest używany w zwykłych zapytaniach HTTP do Places API, dlatego nie może mieć ograniczenia do aplikacji na Androida. Należy go ograniczyć do Places API. Klucz mapy `GOOGLE_MAPS_ANDROID_API_KEY` warto ograniczyć do pakietu `com.gabrynia67.destivo`.

Funkcje serwerowe wdraża się poleceniami:

```bash
npx supabase functions deploy transport-search --use-api
npx supabase functions deploy delete-account --use-api
```

Migracje bazy danych znajdują się w katalogu `supabase/migrations`.

## Testy

```bash
npm test
```

Testy obejmują logikę aplikacji (m.in. optymalizację trasy, grupowanie atrakcji w dni, listę pakowania, szyfrowanie sejfu i synchronizację) oraz ekrany. Aktualnie jest to 59 zestawów i 652 testy.

Polecenie `npm run benchmark` uruchamia porównanie algorytmów optymalizacji trasy. Część oparta na danych drogowych Krakowa wymaga najpierw pobrania macierzy czasów z działających serwerów OSRM (domyślnie `localhost:5000` dla samochodu i `localhost:5001` dla pieszych):

```bash
node scripts/benchmark/fetch-krakow-osrm.mjs
npm run benchmark
```

Wyniki i wykresy zapisywane są w katalogu `docs/benchmark/`.

## Struktura katalogów

```
src/
  screens/       ekrany aplikacji (kreator, plan podróży, sejf, profil)
  components/    komponenty wielokrotnego użytku
  lib/           logika aplikacji: algorytmy, szyfrowanie, PDF, usługi zewnętrzne
  store/         stan aplikacji (Zustand)
  navigation/    nawigacja
  i18n/          tłumaczenia PL / EN
supabase/        migracje bazy danych i funkcje Edge Functions
scripts/         sprawdzanie kluczy i benchmark algorytmów
__tests__/       testy
```

## Znane ograniczenia

- Wybór transportu jest rekomendacją rodzaju transportu na podstawie odległości, a nie wyszukiwarką połączeń.
- Odczytywane są tylko kody QR. Kody Aztec i PDF417, stosowane na części biletów kolejowych i kart pokładowych, nie są obsługiwane.
- Powiadomienie po wejściu w strefę wokół miejsca odjazdu działa dla jednego, najbliższego odjazdu.
- Pliki z sejfu są przechowywane tylko na urządzeniu i nie są przenoszone na inny telefon.
