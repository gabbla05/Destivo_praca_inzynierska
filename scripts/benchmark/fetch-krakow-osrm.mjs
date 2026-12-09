/**
 * Pobiera z własnego serwera OSRM dla Krakowa prawdziwe macierze czasów przejścia (pieszo) i przejazdu (auto)
 * i zapisuje je do scripts/benchmark/data/krakow-osrm.json. Benchmark (npm run benchmark) liczy potem
 * na tych danych bez serwera, więc wyniki są powtarzalne.
 *
 * Uruchomienie: node scripts/benchmark/fetch-krakow-osrm.mjs
 * Serwery (domyślnie Docker na tym komputerze): OSRM_CAR_URL=http://localhost:5000 OSRM_FOOT_URL=http://localhost:5001
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, 'data', 'krakow-osrm.json');
const SERVERS = {
  foot: process.env.OSRM_FOOT_URL || 'http://localhost:5001',
  driving: process.env.OSRM_CAR_URL || 'http://localhost:5000',
};

// Te same parametry co benchmark na macierzach modelowych (benchmark-tsp.bench.ts)
// Do 13 punktów jest znane optimum (Held-Karp); większe zestawy pokazują zachowanie heurystyk przy długich trasach.
// 100 punktów to domyślny limit rozmiaru tabeli serwera OSRM (--max-table-size).
const SIZES = [5, 6, 7, 8, 10, 12, 13, 15, 20, 25, 30, 40, 50, 75, 100];
const REPETITIONS = 20;
const BASE_SEED = 20261115;
const AREA = { latMin: 50.02, latMax: 50.1, lonMin: 19.88, lonMax: 20.05 };

// Plan wyjazdu: dni × atrakcje na dzień, jeden nocleg w centrum
const PLANS = [
  [2, 5], [3, 4], [3, 6], [4, 5], [5, 5], [6, 6],
];
const PLAN_REPETITIONS = 20;
// Okolice turystyczne Krakowa (środek, rozrzut ok. 400-500 m)
const DISTRICTS = [
  { name: 'Stare Miasto', lat: 50.0617, lon: 19.9373 },
  { name: 'Kazimierz', lat: 50.0515, lon: 19.9465 },
  { name: 'Podgórze', lat: 50.044, lon: 19.955 },
  { name: 'Nowa Huta', lat: 50.072, lon: 20.037 },
  { name: 'Salwator', lat: 50.054, lon: 19.905 },
  { name: 'Kleparz', lat: 50.072, lon: 19.93 },
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r6 = (v) => Number(v.toFixed(6));

function uniformPoints(n, seed) {
  const rnd = mulberry32(seed);
  return Array.from({ length: n }, () => ({
    lat: r6(AREA.latMin + rnd() * (AREA.latMax - AREA.latMin)),
    lon: r6(AREA.lonMin + rnd() * (AREA.lonMax - AREA.lonMin)),
  }));
}

function gauss(rnd) {
  return Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
}

/** Plan wyjazdu: nocleg + atrakcje. scenario 'uniform' - losowo w całym obszarze, 'districts' - wokół okolic. */
function planPoints(days, perDay, scenario, seed) {
  const rnd = mulberry32(seed);
  const hotel = { lat: r6(50.0617 + (rnd() - 0.5) * 0.01), lon: r6(19.9373 + (rnd() - 0.5) * 0.014) };
  const m = days * perDay;
  let attractions;
  if (scenario === 'uniform') {
    attractions = uniformPoints(m, seed ^ 0x5bd1e995);
  } else {
    // tyle okolic, ile dni; atrakcje losowo między nimi (okolice nie muszą być równe)
    const chosen = [...DISTRICTS].sort(() => rnd() - 0.5).slice(0, Math.min(days, DISTRICTS.length));
    attractions = Array.from({ length: m }, () => {
      const d = chosen[Math.floor(rnd() * chosen.length)];
      return { lat: r6(d.lat + gauss(rnd) * 0.004), lon: r6(d.lon + gauss(rnd) * 0.006) };
    });
  }
  return [hotel, ...attractions];
}

async function table(profile, points) {
  const coords = points.map((p) => `${p.lon},${p.lat}`).join(';');
  const osrmProfile = profile === 'foot' ? 'foot' : 'driving';
  const url = `${SERVERS[profile]}/table/v1/${osrmProfile}/${coords}?annotations=duration,distance`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${profile}: HTTP ${res.status}`);
  const data = await res.json();
  if (data.code !== 'Ok') throw new Error(`${profile}: ${data.code}`);
  const ok = data.durations.every((row) => row.every((v) => Number.isFinite(v)));
  if (!ok) return null; // punkt bez dojścia (np. teren zamknięty) - losujemy zestaw jeszcze raz
  return {
    durations: data.durations.map((row) => row.map((v) => Number(v.toFixed(1)))),
    distances: data.distances.map((row) => row.map((v) => Math.round(v))),
  };
}

/** Losuje zestaw i pobiera macierz; przy punkcie bez dojścia losuje ponownie (zapamiętuje użyte ziarno). */
async function fetchValid(profile, makePoints, seed) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const usedSeed = seed + attempt * 7919;
    const points = makePoints(usedSeed);
    const m = await table(profile, points);
    if (m) return { seed: usedSeed, points, ...m };
  }
  throw new Error(`Nie udało się wylosować zestawu z dojściem do wszystkich punktów (ziarno ${seed})`);
}

const started = Date.now();
const tsp = [];
for (const profile of ['foot', 'driving']) {
  for (const n of SIZES) {
    for (let run = 0; run < REPETITIONS; run++) {
      const seed = BASE_SEED + n * 1000 + run;
      tsp.push({ profile, n, run, ...(await fetchValid(profile, (s) => uniformPoints(n, s), seed)) });
    }
    process.stdout.write(`TSP ${profile} n=${n} ok\n`);
  }
}

const plans = [];
for (const scenario of ['districts', 'uniform']) {
  for (const [days, perDay] of PLANS) {
    for (let run = 0; run < PLAN_REPETITIONS; run++) {
      const seed = BASE_SEED + 500000 + days * 10000 + perDay * 100 + run + (scenario === 'uniform' ? 50000 : 0);
      plans.push({ scenario, days, perDay, run, ...(await fetchValid('foot', (s) => planPoints(days, perDay, scenario, s), seed)) });
    }
    process.stdout.write(`plan ${scenario} ${days}x${perDay} ok\n`);
  }
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({
  meta: {
    fetchedAt: new Date().toISOString(),
    source: 'własny serwer OSRM (Docker), dane OpenStreetMap dla Krakowa',
    servers: SERVERS,
    area: AREA,
    sizes: SIZES,
    repetitions: REPETITIONS,
    plans: PLANS,
    planRepetitions: PLAN_REPETITIONS,
    districts: DISTRICTS,
    units: { durations: 's', distances: 'm' },
  },
  tsp,
  plans,
}));
console.log(`zapisano ${OUT}: ${tsp.length} macierzy TSP, ${plans.length} planów, ${((Date.now() - started) / 1000).toFixed(1)} s`);
