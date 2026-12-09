import { pickNewerPacking } from '../src/lib/packingSync';
import { buildCloudTripRow } from '../src/lib/tripSync';

const list = (lastUpdated: string, title: string) =>
  JSON.stringify({ tripId: 't1', lastUpdated, items: [{ id: 'i1', title, checked: true }] });

describe('synchronizacja listy pakowania', () => {
  test('wybiera nowszą wersję listy (np. zmienioną na innym telefonie)', () => {
    const older = list('2026-12-01T10:00:00.000Z', 'stara');
    const newer = list('2026-12-03T10:00:00.000Z', 'nowa');
    expect(pickNewerPacking(older, newer)).toBe(newer);
    expect(pickNewerPacking(newer, older)).toBe(newer);
    expect(pickNewerPacking(null, newer)).toBe(newer);
    expect(pickNewerPacking(older, null)).toBe(older);
  });

  test('wiersz wysyłany na serwer zawiera listę pakowania, gdy telefon ją ma', () => {
    const packing = list('2026-12-03T10:00:00.000Z', 'paszport');
    const row = buildCloudTripRow({ id: 'a', trip_name: 'X', packing_data: packing }, 'u1') as any;
    expect(row.packing_data).toBe(packing);
  });

  test('brak listy na telefonie nie nadpisuje listy zapisanej na serwerze', () => {
    const row = buildCloudTripRow({ id: 'a', trip_name: 'X', packing_data: null }, 'u1') as any;
    expect('packing_data' in row).toBe(false);
  });
});
