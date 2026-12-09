import { GeoPoint, haversineDistance } from './routeOptimization';

/**
 * Podział atrakcji między dni wyjazdu tak, by każdy dzień obejmował jedną okolicę
 * (wariant problemu marszrutyzacji pojazdów, VRP: każdy dzień to „pojazd” z pętlą hotel → atrakcje → hotel).
 *
 * 1. Podział kątowy (sweep, Gillett i Miller 1974): atrakcje sortujemy po kącie wokół hotelu
 *    i tniemy na kolejne wycinki - sąsiednie kątowo miejsca trafiają do tego samego dnia.
 *    Sprawdzamy każdy punkt startu wycinków i wybieramy podział o najkrótszej łącznej trasie.
 * 2. Poprawa lokalna: zamieniamy parami atrakcje z dwóch różnych dni, dopóki skraca to łączną trasę.
 *
 * Liczba atrakcji w każdym dniu zostaje taka jak w planie użytkownika (dzień przyjazdu może mieć ich mniej),
 * zmienia się tylko to, KTÓRE atrakcje przypadają na który dzień.
 */

export interface DayPlanInput {
  day: string;
  /** Nocleg tego dnia (start i koniec pętli); null - dzień bez noclegu, ścieżka otwarta. */
  hotel: GeoPoint | null;
  /** Ile atrakcji ma mieć ten dzień. */
  capacity: number;
}

export interface DayAssignmentResult {
  /** id atrakcji -> dzień */
  dayById: Record<string, string>;
  /** Łączna długość tras (km, w linii prostej) przed i po podziale - do pokazania zysku. */
  originalKm: number;
  optimizedKm: number;
  movedCount: number;
}

type Point = Pick<GeoPoint, 'id' | 'lat' | 'lon'>;
const km = (a: Point, b: Point) => haversineDistance(a.lat, a.lon, b.lat, b.lon);
const distanceTable = (nodes: Point[]) => nodes.map((a) => nodes.map((b) => km(a, b)));

/**
 * Długość pętli dnia na gotowej tablicy odległości: najbliższy sąsiad od hotelu + 2-opt
 * (szybkie oszacowanie do porównywania podziałów; odległości liczone raz, nie w każdej pętli).
 */
// Pętle bez operatora `...` i zamian przez destrukturyzację: Babel zamienia je na wolne funkcje
// pomocnicze, a ta funkcja jest wołana tysiące razy (na telefonie liczy się każda mikrosekunda).
function loopKm(dist: number[][], hotel: number | null, stops: number[]): number {
  if (stops.length === 0) return 0;
  const left = stops.slice();
  const loop: number[] = [];
  let current = hotel === null ? left.shift()! : hotel;
  loop.push(current);
  while (left.length) {
    let best = 0;
    for (let i = 1; i < left.length; i++) if (dist[current][left[i]] < dist[current][left[best]]) best = i;
    current = left.splice(best, 1)[0];
    loop.push(current);
  }
  if (hotel !== null) loop.push(hotel);

  // 2-opt (wewnętrzne punkty pętli; początek i koniec zostają): odwrócenie odcinka i..j w miejscu
  for (let improved = true; improved; ) {
    improved = false;
    for (let i = 1; i < loop.length - 2; i++) {
      for (let j = i + 1; j < loop.length - 1; j++) {
        const delta = dist[loop[i - 1]][loop[j]] + dist[loop[i]][loop[j + 1]]
          - dist[loop[i - 1]][loop[i]] - dist[loop[j]][loop[j + 1]];
        if (delta < -1e-9) {
          for (let a = i, b = j; a < b; a++, b--) {
            const t = loop[a];
            loop[a] = loop[b];
            loop[b] = t;
          }
          improved = true;
        }
      }
    }
  }
  let total = 0;
  for (let k = 1; k < loop.length; k++) total += dist[loop[k - 1]][loop[k]];
  return total;
}

/** Długość pętli dnia (km w linii prostej) dla hotelu i listy atrakcji. */
export function estimateDayLoopKm(hotel: Point | null, points: Point[]): number {
  const nodes = hotel ? points.concat([hotel]) : points;
  return loopKm(distanceTable(nodes), hotel ? points.length : null, points.map((_, i) => i));
}

export function assignAttractionsToDays(
  attractions: Point[],
  days: DayPlanInput[],
  currentDayById: Record<string, string>
): DayAssignmentResult {
  // Węzły: atrakcje 0..m-1, potem noclegi; odległości liczone raz
  const m = attractions.length;
  const hotelNodes: Point[] = [];
  const hotelOf = days.map((d) => {
    if (!d.hotel) return null;
    const known = hotelNodes.findIndex((h) => h.lat === d.hotel!.lat && h.lon === d.hotel!.lon);
    if (known >= 0) return m + known;
    hotelNodes.push(d.hotel);
    return m + hotelNodes.length - 1;
  });
  const dist = distanceTable(attractions.concat(hotelNodes));
  const dayLoop = (d: number, group: number[]) => loopKm(dist, hotelOf[d], group);
  const groupsCost = (groups: number[][]) => groups.reduce((sum, group, d) => sum + dayLoop(d, group), 0);

  const originalGroups = days.map((d) =>
    attractions.map((a, i) => (currentDayById[a.id] === d.day ? i : -1)).filter((i) => i >= 0)
  );
  const originalKm = groupsCost(originalGroups);

  const total = days.reduce((sum, d) => sum + d.capacity, 0);
  if (days.length < 2 || m < 3 || total !== m) {
    return { dayById: { ...currentDayById }, originalKm, optimizedKm: originalKm, movedCount: 0 };
  }

  // 1. Podział kątowy wokół środka noclegów
  const centreOf = (pts: Point[]) => ({
    lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length,
    lon: pts.reduce((s, p) => s + p.lon, 0) / pts.length,
  });
  const centre = centreOf(hotelNodes.length ? hotelNodes : attractions);
  const angle = (i: number) => Math.atan2(attractions[i].lat - centre.lat, attractions[i].lon - centre.lon);
  const byAngle = attractions.map((_, i) => i).sort((a, b) => angle(a) - angle(b));

  let bestGroups = originalGroups;
  let bestKm = originalKm;
  for (let start = 0; start < m; start++) {
    const rotated = byAngle.slice(start).concat(byAngle.slice(0, start));
    let offset = 0;
    const groups = days.map((d) => rotated.slice(offset, (offset += d.capacity)));
    const cost = groupsCost(groups);
    if (cost < bestKm - 1e-9) {
      bestKm = cost;
      bestGroups = groups;
    }
  }

  // 2. Poprawa lokalna: zamiana dwóch atrakcji między dniami, dopóki skraca łączną trasę
  const groups = bestGroups.map((g) => g.slice());
  const dayKm = groups.map((g, d) => dayLoop(d, g));
  for (let improved = true, rounds = 0; improved && rounds < 50; rounds++) {
    improved = false;
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        for (let i = 0; i < groups[a].length; i++) {
          for (let j = 0; j < groups[b].length; j++) {
            const nextA = groups[a].slice();
            const nextB = groups[b].slice();
            nextA[i] = groups[b][j];
            nextB[j] = groups[a][i];
            const kmA = dayLoop(a, nextA);
            const kmB = dayLoop(b, nextB);
            if (kmA + kmB < dayKm[a] + dayKm[b] - 1e-6) {
              groups[a] = nextA;
              groups[b] = nextB;
              dayKm[a] = kmA;
              dayKm[b] = kmB;
              improved = true;
            }
          }
        }
      }
    }
  }

  const optimizedKm = dayKm.reduce((s, v) => s + v, 0);
  if (optimizedKm >= originalKm - 1e-6) {
    return { dayById: { ...currentDayById }, originalKm, optimizedKm: originalKm, movedCount: 0 };
  }
  // Grupy o tej samej liczbie atrakcji i tym samym noclegu można zamienić dniami bez zmiany długości tras:
  // wybieramy przypisanie, które zostawia jak najwięcej atrakcji w ich dotychczasowym dniu
  const kept = (g: number[], d: number) => g.filter((i) => currentDayById[attractions[i].id] === days[d].day).length;
  const sameSlot = (a: number, b: number) => days[a].capacity === days[b].capacity && hotelOf[a] === hotelOf[b];
  for (let changed = true; changed; ) {
    changed = false;
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        if (sameSlot(a, b) && kept(groups[a], b) + kept(groups[b], a) > kept(groups[a], a) + kept(groups[b], b)) {
          const t = groups[a];
          groups[a] = groups[b];
          groups[b] = t;
          changed = true;
        }
      }
    }
  }

  const dayById: Record<string, string> = {};
  groups.forEach((g, d) => g.forEach((i) => (dayById[attractions[i].id] = days[d].day)));
  const movedCount = attractions.filter((a) => dayById[a.id] !== currentDayById[a.id]).length;
  return { dayById, originalKm, optimizedKm, movedCount };
}
