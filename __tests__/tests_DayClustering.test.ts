import { assignAttractionsToDays, estimateDayLoopKm } from '../src/lib/dayClustering';
import type { GeoPoint } from '../src/lib/routeOptimization';

const hotel: GeoPoint = { id: 'hotel', title: 'Hotel', lat: 50.06, lon: 19.94 };

// Trzy okolice po 4 miejsca: Stare Miasto (północ), Kazimierz (południe), Nowa Huta (wschód)
const area = (name: string, lat: number, lon: number): GeoPoint[] =>
  Array.from({ length: 4 }, (_, i) => ({ id: `${name}-${i}`, title: `${name} ${i}`, lat: lat + i * 0.001, lon: lon + i * 0.001 }));
const north = area('north', 50.07, 19.94);
const south = area('south', 50.04, 19.94);
const east = area('east', 50.07, 20.03);
const all = [...north, ...south, ...east];
const days = ['01-09-2026', '02-09-2026', '03-09-2026'].map((day) => ({ day, hotel, capacity: 4 }));

// Plan użytkownika: każdy dzień miesza wszystkie trzy okolice
const mixed: Record<string, string> = {};
all.forEach((point, index) => { mixed[point.id] = days[index % 3].day; });

describe('assignAttractionsToDays', () => {
  test('każda okolica trafia w całości do jednego dnia', () => {
    const result = assignAttractionsToDays(all, days, mixed);
    for (const group of [north, south, east]) {
      const daysOfGroup = new Set(group.map((point) => result.dayById[point.id]));
      expect(daysOfGroup.size).toBe(1);
    }
    expect(result.optimizedKm).toBeLessThan(result.originalKm * 0.7);
  });

  test('zachowuje liczbę atrakcji w każdym dniu', () => {
    const result = assignAttractionsToDays(all, days, mixed);
    for (const { day, capacity } of days) {
      expect(Object.values(result.dayById).filter((d) => d === day)).toHaveLength(capacity);
    }
  });

  test('nie rusza planu, który już jest pogrupowany', () => {
    const grouped: Record<string, string> = {};
    [north, south, east].forEach((group, index) => group.forEach((p) => { grouped[p.id] = days[index].day; }));
    const result = assignAttractionsToDays(all, days, grouped);
    expect(result.movedCount).toBe(0);
    expect(result.dayById).toEqual(grouped);
  });

  test('pętla dnia hotel → atrakcje → hotel jest dłuższa niż ścieżka bez powrotu', () => {
    expect(estimateDayLoopKm(hotel, north)).toBeGreaterThan(estimateDayLoopKm(null, north));
    expect(estimateDayLoopKm(hotel, [])).toBe(0);
  });
});
