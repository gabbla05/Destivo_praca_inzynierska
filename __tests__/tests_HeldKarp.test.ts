import {
  calculatePathDistance,
  isPermutation,
  solveBruteForceTSP,
  solveHeldKarpTSP,
  HELD_KARP_MAX_POINTS,
} from '../src/lib/routeOptimization';

/** Losowa macierz asymetryczna (czasy przejazdu tam i z powrotem różnią się jak przy ulicach jednokierunkowych). */
function randomAsymmetricMatrix(n: number, seed: number): number[][] {
  let state = seed;
  const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648);
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0 : Math.round(60 + random() * 1800)))
  );
}

/** Najkrótsza pętla przez wszystkie punkty, sprawdzona przez przegląd wszystkich permutacji. */
function bruteForceLoopCost(matrix: number[][]): number {
  const rest = matrix.map((_, i) => i).slice(1);
  let best = Infinity;
  const permute = (prefix: number[], left: number[]) => {
    if (left.length === 0) {
      const route = [0, ...prefix, 0];
      best = Math.min(best, calculatePathDistance(route, matrix));
      return;
    }
    left.forEach((node, k) => permute([...prefix, node], [...left.slice(0, k), ...left.slice(k + 1)]));
  };
  permute([], rest);
  return best;
}

describe('solveHeldKarpTSP - metoda dokładna (programowanie dynamiczne)', () => {
  test('ścieżka otwarta: koszt równy optimum z przeglądu zupełnego (n = 3…8, macierze asymetryczne)', () => {
    for (let n = 3; n <= 8; n++) {
      for (let seed = 1; seed <= 5; seed++) {
        const matrix = randomAsymmetricMatrix(n, n * 100 + seed);
        const route = solveHeldKarpTSP(matrix, false);
        const exact = solveBruteForceTSP(matrix, true)!;

        expect(route[0]).toBe(0);
        expect(isPermutation(route, n)).toBe(true);
        expect(calculatePathDistance(route, matrix)).toBeCloseTo(exact.distance, 6);
      }
    }
  });

  test('pętla hotel → atrakcje → hotel: koszt równy optimum z przeglądu zupełnego', () => {
    for (let n = 3; n <= 8; n++) {
      const matrix = randomAsymmetricMatrix(n, 7000 + n);
      const route = solveHeldKarpTSP(matrix, true);
      const loopCost = calculatePathDistance([...route, 0], matrix);

      expect(loopCost).toBeCloseTo(bruteForceLoopCost(matrix), 6);
    }
  });

  test('odrzuca więcej punktów niż limit (pamięć rośnie jak 2^n)', () => {
    const tooBig = randomAsymmetricMatrix(HELD_KARP_MAX_POINTS + 1, 1);
    expect(() => solveHeldKarpTSP(tooBig, true)).toThrow('limit');
  });
});
