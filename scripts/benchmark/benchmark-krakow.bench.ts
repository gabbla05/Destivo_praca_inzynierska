/// <reference types="jest" />
/**
 * Benchmark na prawdziwych danych drogowych Krakowa (własny serwer OSRM, dane OpenStreetMap).
 * Uruchomienie: npm run benchmark  ->  wyniki i wykresy w docs/benchmark/krakow/
 *
 * Dane wejściowe (scripts/benchmark/data/krakow-osrm.json) pobiera raz skrypt fetch-krakow-osrm.mjs,
 * więc pomiar jest powtarzalny bez działającego serwera.
 *
 * Trzy pytania:
 *  1. Jak dobre są algorytmy na prawdziwych czasach przejścia i przejazdu (macierz asymetryczna z OSRM)?
 *  2. Ile tracimy, jeśli kolejność ułożymy w linii prostej (haversine), a idziemy prawdziwymi ulicami?
 *  3. Ile minut marszu oszczędza grupowanie okolic w dni (src/lib/dayClustering.ts)?
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';
import {
  buildDistanceMatrix,
  calculatePathDistance,
  solveGreedyTSP,
  solveTwoOptTSP,
  solveSimulatedAnnealingTSP,
  solveHeldKarpTSP,
  HELD_KARP_MAX_POINTS,
} from '../../src/lib/routeOptimization';
import { assignAttractionsToDays } from '../../src/lib/dayClustering';
import { lineChart, barChart, SERIES_STYLE } from './charts';

const DATA_FILE = path.join(__dirname, 'data', 'krakow-osrm.json');
const OUT_DIR = path.join(__dirname, '..', '..', 'docs', 'benchmark', 'krakow');
const EXACT_MAX_N = HELD_KARP_MAX_POINTS;
/** Dodatkowe uruchomienia wyżarzania do wyznaczenia najlepszej znanej trasy dla n > 13. */
const REFERENCE_SEEDS = [1, 2, 3, 4, 5];

type Profile = 'foot' | 'driving';
type AlgoId = 'greedy' | '2opt' | 'simulated_annealing' | 'held_karp';
const HEURISTICS: AlgoId[] = ['greedy', '2opt', 'simulated_annealing'];
const PROFILE_LABEL: Record<Profile, string> = { foot: 'pieszo', driving: 'samochodem' };

interface LatLon { lat: number; lon: number }
interface TspInstance { profile: Profile; n: number; run: number; seed: number; points: LatLon[]; durations: number[][] }
interface PlanInstance {
  scenario: 'districts' | 'uniform';
  days: number;
  perDay: number;
  run: number;
  seed: number;
  points: LatLon[];
  durations: number[][];
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const round = (v: number, d = 3) => Number(v.toFixed(d));
const toCsv = (rows: Array<Record<string, unknown>>) => {
  const header = Object.keys(rows[0]);
  return [header.join(','), ...rows.map((r) => header.map((h) => r[h]).join(','))].join('\n') + '\n';
};
function timed<T>(fn: () => T): { result: T; ms: number } {
  const t0 = performance.now();
  const result = fn();
  return { result, ms: performance.now() - t0 };
}

/** Najlepsza kolejność (ścieżka ze stałym startem): dokładnie do 13 punktów, powyżej wyżarzanie. */
function bestPath(matrix: number[][], seed: number): number[] {
  if (matrix.length <= EXACT_MAX_N) return solveHeldKarpTSP(matrix, false);
  const start = solveGreedyTSP(matrix, 0).route;
  const improved = solveTwoOptTSP(start, matrix, true).route;
  return solveSimulatedAnnealingTSP(improved, matrix, true, seed).route;
}

/** Najkrótsza pętla hotel -> atrakcje -> hotel na macierzy czasów (dokładnie, Held-Karp). */
function loopSeconds(durations: number[][], hotel: number, group: number[]): number {
  if (group.length === 0) return 0;
  const idx = [hotel, ...group];
  const sub = idx.map((i) => idx.map((j) => durations[i][j]));
  const route = solveHeldKarpTSP(sub, true);
  return calculatePathDistance(route, sub) + sub[route[route.length - 1]][0];
}

/** Asymetria macierzy: średnia |A->B - B->A| względem średniej z obu kierunków. */
function asymmetry(matrix: number[][]) {
  const rel: number[] = [];
  for (let i = 0; i < matrix.length; i++) {
    for (let j = i + 1; j < matrix.length; j++) {
      const avg = (matrix[i][j] + matrix[j][i]) / 2;
      if (avg > 0) rel.push(Math.abs(matrix[i][j] - matrix[j][i]) / avg);
    }
  }
  return { mean: mean(rel), over10: rel.filter((r) => r > 0.1).length / rel.length };
}

const hasData = fs.existsSync(DATA_FILE);
(hasData ? test : test.skip)('benchmark na danych OSRM dla Krakowa: algorytmy, linia prosta, grupowanie dni', () => {
  const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8')) as { meta: any; tsp: TspInstance[]; plans: PlanInstance[] };
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // ---------- 1 i 2: algorytmy na prawdziwej macierzy + kolejność ułożona w linii prostej ----------
  const tspRows: Array<Record<string, any>> = [];
  const asym: Record<Profile, number[]> = { foot: [], driving: [] };
  const asymOver10: Record<Profile, number[]> = { foot: [], driving: [] };

  for (const inst of data.tsp) {
    const matrix = inst.durations; // sekundy
    const a = asymmetry(matrix);
    asym[inst.profile].push(a.mean);
    asymOver10[inst.profile].push(a.over10);

    const greedy = timed(() => solveGreedyTSP(matrix, 0));
    const twoOpt = timed(() => solveTwoOptTSP(greedy.result.route, matrix, true));
    // Jak w aplikacji: wyżarzanie startuje z trasy poprawionej przez 2-opt (zachłanny -> 2-opt -> wyżarzanie)
    const sa = timed(() => solveSimulatedAnnealingTSP(twoOpt.result.route, matrix, true, inst.seed));
    const heldKarp = inst.n <= EXACT_MAX_N ? timed(() => solveHeldKarpTSP(matrix, false)) : null;
    // Kolejność ułożona na odległościach w linii prostej, przejście liczone prawdziwymi ulicami
    const straight = bestPath(buildDistanceMatrix(inst.points.map((p, i) => ({ id: `p${i}`, ...p })) as any), inst.seed);

    const results: Array<{ id: string; cost: number; ms: number }> = [
      { id: 'greedy', cost: greedy.result.distance, ms: greedy.ms },
      { id: '2opt', cost: twoOpt.result.distance, ms: greedy.ms + twoOpt.ms },
      { id: 'simulated_annealing', cost: sa.result.distance, ms: greedy.ms + twoOpt.ms + sa.ms },
      { id: 'straight_line_plan', cost: calculatePathDistance(straight, matrix), ms: 0 },
    ];
    if (heldKarp) results.push({ id: 'held_karp', cost: calculatePathDistance(heldKarp.result, matrix), ms: heldKarp.ms });
    const exact = results.find((r) => r.id === 'held_karp');
    const solvers = results.filter((r) => r.id !== 'straight_line_plan');
    // Powyżej 13 punktów optimum nie jest znane. Punktem odniesienia jest najlepsza znana trasa:
    // najlepszy wynik spośród heurystyk oraz dodatkowych uruchomień wyżarzania z innymi ziarnami.
    const bestKnown = exact
      ? exact.cost
      : Math.min(
          ...solvers.map((r) => r.cost),
          ...REFERENCE_SEEDS.map((k) =>
            solveSimulatedAnnealingTSP(twoOpt.result.route, matrix, true, inst.seed + k * 7919).distance
          )
        );
    const reference = bestKnown;
    for (const r of results) {
      tspRows.push({
        profile: inst.profile,
        n: inst.n,
        run: inst.run,
        seed: inst.seed,
        algorithm: r.id,
        cost_min: round(r.cost / 60, 2),
        time_ms: round(r.ms, 4),
        gap_percent: round(((r.cost - reference) / reference) * 100),
        reference: exact ? 'exact' : 'best_found',
      });
    }
  }
  // Sanity: nic nie jest lepsze od prawdziwego optimum
  tspRows.filter((r) => r.reference === 'exact').forEach((r) => expect(r.gap_percent).toBeGreaterThanOrEqual(-1e-3));

  const sizes = Array.from(new Set(data.tsp.map((t) => t.n))).sort((a, b) => a - b);
  const algoIds = ['greedy', '2opt', 'simulated_annealing', 'held_karp', 'straight_line_plan'];
  const tspSummary = (['foot', 'driving'] as Profile[]).flatMap((profile) =>
    sizes.flatMap((n) =>
      algoIds
        .map((id) => ({ id, list: tspRows.filter((r) => r.profile === profile && r.n === n && r.algorithm === id) }))
        .filter(({ list }) => list.length > 0)
        .map(({ id, list }) => ({
          profile,
          n,
          algorithm: id,
          runs: list.length,
          reference: list[0].reference,
          median_time_ms: round(median(list.map((r) => r.time_ms)), 4),
          mean_cost_min: round(mean(list.map((r) => r.cost_min)), 1),
          mean_gap_percent: round(mean(list.map((r) => r.gap_percent))),
          max_gap_percent: round(Math.max(...list.map((r) => r.gap_percent))),
          optimal_share_percent: round((list.filter((r) => r.gap_percent < 1e-6).length / list.length) * 100, 1),
        }))
    )
  );
  fs.writeFileSync(path.join(OUT_DIR, 'tsp_results.csv'), toCsv(tspRows));
  fs.writeFileSync(path.join(OUT_DIR, 'tsp_summary.csv'), toCsv(tspSummary));

  const gapSeries = (profile: Profile, ids: string[]) =>
    ids.map((id) => ({
      id,
      points: tspSummary.filter((s) => s.profile === profile && s.algorithm === id).map((s) => ({ x: s.n, y: s.mean_gap_percent })),
    }));
  for (const profile of ['foot', 'driving'] as Profile[]) {
    fs.writeFileSync(
      path.join(OUT_DIR, `gap_vs_n_${profile}.svg`),
      lineChart({
        title: `Odchylenie od optimum na danych OSRM dla Krakowa (${PROFILE_LABEL[profile]})`,
        subtitle: `Prawdziwe czasy ${profile === 'foot' ? 'przejścia' : 'przejazdu'}; n ≤ ${EXACT_MAX_N}: względem optimum, n > ${EXACT_MAX_N}: względem najlepszej znanej trasy`,
        xLabel: 'Liczba punktów trasy (n), skala log.',
        yLabel: 'Średnie odchylenie [%]',
        series: gapSeries(profile, [...HEURISTICS, 'straight_line_plan']),
        logX: true,
        yFormat: (v) => `${v}%`,
      })
    );
    // Czas obliczeń (mediana) w funkcji n, obie osie w skali logarytmicznej
    fs.writeFileSync(
      path.join(OUT_DIR, `time_vs_n_${profile}.svg`),
      lineChart({
        title: `Czas obliczeń na danych OSRM dla Krakowa (${PROFILE_LABEL[profile]})`,
        subtitle: 'Mediana z 20 zestawów punktów; Held-Karp tylko do 13 punktów; obie osie w skali log.',
        xLabel: 'Liczba punktów trasy (n), skala log.',
        yLabel: 'Czas [ms]',
        series: ['greedy', '2opt', 'simulated_annealing', 'held_karp'].map((id) => ({
          id,
          points: tspSummary
            .filter((s) => s.profile === profile && s.algorithm === id)
            .map((s) => ({ x: s.n, y: Math.max(s.median_time_ms, 0.001) })),
        })),
        logY: true,
        logX: true,
      })
    );
  }

  // ---------- 3: grupowanie okolic w dni ----------
  const planRows: Array<Record<string, any>> = [];
  for (const plan of data.plans) {
    const m = plan.days * plan.perDay;
    const dayNames = Array.from({ length: plan.days }, (_, d) => `D${d + 1}`);
    const hotel = { id: 'hotel', title: 'Hotel', ...plan.points[0] };
    const attractions = plan.points.slice(1).map((p, i) => ({ id: `a${i + 1}`, title: `Atrakcja ${i + 1}`, ...p }));

    // Plan użytkownika: atrakcje rozdzielone na dni losowo (bez patrzenia na mapę)
    const rnd = mulberry32(plan.seed ^ 0x27d4eb2d);
    const order = attractions.map((_, i) => i).sort(() => rnd() - 0.5);
    const currentDayById: Record<string, string> = {};
    order.forEach((attrIdx, k) => { currentDayById[attractions[attrIdx].id] = dayNames[Math.floor(k / plan.perDay)]; });

    const days = dayNames.map((day) => ({ day, hotel: hotel as any, capacity: plan.perDay }));
    const grouping = timed(() => assignAttractionsToDays(attractions as any, days, currentDayById));
    const totalMinutes = (dayById: Record<string, string>) =>
      dayNames.reduce((sum, day) => {
        const group = attractions.map((a, i) => (dayById[a.id] === day ? i + 1 : -1)).filter((i) => i > 0);
        return sum + loopSeconds(plan.durations, 0, group);
      }, 0) / 60;

    const before = totalMinutes(currentDayById);
    const after = totalMinutes(grouping.result.dayById);
    planRows.push({
      scenario: plan.scenario,
      days: plan.days,
      per_day: plan.perDay,
      attractions: m,
      run: plan.run,
      seed: plan.seed,
      random_plan_min: round(before, 1),
      grouped_min: round(after, 1),
      saving_percent: round(((before - after) / before) * 100, 2),
      moved: grouping.result.movedCount,
      grouping_ms: round(grouping.ms, 3),
    });
  }
  fs.writeFileSync(path.join(OUT_DIR, 'grouping_results.csv'), toCsv(planRows));

  const configs = Array.from(new Set(planRows.map((r) => `${r.days}x${r.per_day}`)));
  const groupingSummary = (['districts', 'uniform'] as const).flatMap((scenario) =>
    configs.map((cfg) => {
      const list = planRows.filter((r) => r.scenario === scenario && `${r.days}x${r.per_day}` === cfg);
      return {
        scenario,
        plan: cfg,
        runs: list.length,
        mean_random_plan_min: round(mean(list.map((r) => r.random_plan_min)), 1),
        mean_grouped_min: round(mean(list.map((r) => r.grouped_min)), 1),
        mean_saving_percent: round(mean(list.map((r) => r.saving_percent)), 1),
        min_saving_percent: round(Math.min(...list.map((r) => r.saving_percent)), 1),
        worse_share_percent: round((list.filter((r) => r.saving_percent < 0).length / list.length) * 100, 1),
        mean_moved: round(mean(list.map((r) => r.moved)), 1),
        median_grouping_ms: round(median(list.map((r) => r.grouping_ms)), 2),
      };
    })
  );
  fs.writeFileSync(path.join(OUT_DIR, 'grouping_summary.csv'), toCsv(groupingSummary));

  for (const scenario of ['districts', 'uniform'] as const) {
    const rows = groupingSummary.filter((s) => s.scenario === scenario);
    fs.writeFileSync(
      path.join(OUT_DIR, `grouping_${scenario}.svg`),
      barChart({
        title: `Grupowanie okolic w dni: łączny czas marszu (${scenario === 'districts' ? 'atrakcje w okolicach' : 'atrakcje rozrzucone równomiernie'})`,
        subtitle: 'Czasy przejścia z OSRM; każdy dzień: optymalna pętla hotel → atrakcje → hotel; średnia z 20 planów',
        yLabel: 'Łączny czas marszu [min]',
        categories: rows.map((r) => r.plan.replace('x', ' dni × ') + ' atr.'),
        series: [
          { id: 'random_plan', values: rows.map((r) => r.mean_random_plan_min) },
          { id: 'grouped', values: rows.map((r) => r.mean_grouped_min) },
        ],
        valueLabels: rows.map((r) => `−${r.mean_saving_percent.toFixed(1)}%`),
      })
    );
  }

  const meta = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    cpu: os.cpus()[0]?.model || 'unknown',
    data: data.meta,
    asymmetry: (['foot', 'driving'] as Profile[]).map((p) => ({
      profile: p,
      mean_relative_difference_percent: round(mean(asym[p]) * 100, 2),
      pairs_over_10_percent: round(mean(asymOver10[p]) * 100, 1),
    })),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'results.json'), JSON.stringify({ meta, tspSummary, groupingSummary }, null, 2));

  // eslint-disable-next-line no-console
  console.log(
    [
      ...meta.asymmetry.map((a) => `asymetria ${a.profile}: średnio ${a.mean_relative_difference_percent}%, par >10%: ${a.pairs_over_10_percent}%`),
      ...tspSummary.map((s) => `${s.profile} n=${s.n} ${SERIES_STYLE[s.algorithm]?.label ?? s.algorithm}: ${s.median_time_ms} ms, odchylenie ${s.mean_gap_percent}%`),
      ...groupingSummary.map((g) => `${g.scenario} ${g.plan}: ${g.mean_random_plan_min} -> ${g.mean_grouped_min} min (−${g.mean_saving_percent}%), gorzej w ${g.worse_share_percent}%`),
    ].join('\n')
  );
});
