import { pushTripToCloud } from './tripSync';

/**
 * Synchronizacja listy pakowania z podróżą.
 *
 * Lista jest zapisywana w kolumnie packing_data lokalnej tabeli trips, a dla zalogowanego
 * użytkownika wysyłana razem z całą podróżą do Supabase. Dzięki temu po zalogowaniu
 * na innym telefonie lista pakowania (wraz z zaznaczeniami) jest dostępna tak jak reszta podróży.
 */

/**
 * Baza lokalna ładowana dopiero przy pierwszym użyciu. Dzięki temu sam import asystenta pakowania
 * nie tworzy bazy PowerSync (ważne m.in. w testach, które podmieniają bibliotekę PowerSync).
 */
const getLocalDb = (): any => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('./powersync').powerSync;
};

const rowsOf = (result: any): any[] =>
  (result?.array || result?.rows?._array || result?.rows || []) as any[];

/** Zapisuje listę w wierszu podróży i (bez czekania) wysyła podróż na serwer. */
export async function savePackingToTrip(tripId: string, packingJson: string): Promise<void> {
  try {
    const db = getLocalDb();
    await db.execute('UPDATE trips SET packing_data = ? WHERE id = ?', [packingJson, tripId]);
    // Wysyłka w tle - brak sieci kończy się dopisaniem podróży do listy oczekujących.
    pushTripToCloud(db, tripId).catch(() => false);
  } catch {
    // Brak wiersza podróży (np. lista testowa) - zostaje sama kopia w AsyncStorage.
  }
}

/** Odczytuje listę zapisaną w wierszu podróży (np. pobraną z serwera). */
export async function readPackingFromTrip(tripId: string): Promise<string | null> {
  try {
    const rows = rowsOf(await getLocalDb().execute('SELECT packing_data FROM trips WHERE id = ? LIMIT 1', [tripId]));
    const value = rows[0]?.packing_data;
    return typeof value === 'string' && value.trim() ? value : null;
  } catch {
    return null;
  }
}

/** Z dwóch zapisów listy zwraca nowszy (według pola lastUpdated). */
export function pickNewerPacking(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  try {
    const ta = Date.parse(JSON.parse(a)?.lastUpdated || '') || 0;
    const tb = Date.parse(JSON.parse(b)?.lastUpdated || '') || 0;
    return tb > ta ? b : a;
  } catch {
    return a;
  }
}
