import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { fetchOsrmRouteGeometry } from '../src/lib/routeOptimization';
import { RouteMapPreview } from '../src/components/RouteMapPreview';

const hotel = { id: 'hotel', title: 'Hotel', lat: 50.0617, lon: 19.9373 };
const wawel = { id: 'wawel', title: 'Wawel', lat: 50.054, lon: 19.9354 };
const kazimierz = { id: 'kazimierz', title: 'Kazimierz', lat: 50.0515, lon: 19.9465 };

describe('fetchOsrmRouteGeometry', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('zamienia GeoJSON z OSRM [lon, lat] na współrzędne mapy', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'Ok',
        routes: [{ geometry: { coordinates: [[19.9373, 50.0617], [19.936, 50.058], [19.9354, 50.054]] } }],
      }),
    });
    global.fetch = fetchMock as any;

    const path = await fetchOsrmRouteGeometry([hotel, wawel], { profile: 'walking' });

    expect(path).toEqual([
      { latitude: 50.0617, longitude: 19.9373 },
      { latitude: 50.058, longitude: 19.936 },
      { latitude: 50.054, longitude: 19.9354 },
    ]);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain('/route/v1/foot/19.937300,50.061700;19.935400,50.054000');
    expect(url).toContain('overview=full');
  });

  test('bez odpowiedzi serwerów zgłasza błąd - mapa zostaje przy liniach prostych', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as any;
    await expect(fetchOsrmRouteGeometry([hotel, kazimierz], { profile: 'walking' })).rejects.toThrow('Brak przebiegu trasy');
  });
});

describe('RouteMapPreview', () => {
  test('dzień z przebiegiem z serwera rysuje linię ulicami, bez przerywania', () => {
    const path = [
      { latitude: 50.0617, longitude: 19.9373 },
      { latitude: 50.054, longitude: 19.9354 },
      { latitude: 50.0617, longitude: 19.9373 },
    ];
    render(<RouteMapPreview days={[{ key: 'd1', color: '#F59E0B', hotel, points: [wawel], path }]} />);

    const line = screen.getByTestId('map-polyline');
    expect(line.props.coordinates).toBe(path);
    expect(line.props.lineDashPattern).toBeUndefined();
    expect(screen.getByText('Trasy po ulicach (OSRM)')).toBeTruthy();
  });

  test('bez przebiegu rysuje przerywaną pętlę hotel → atrakcje → hotel w linii prostej', () => {
    render(<RouteMapPreview days={[{ key: 'd1', color: '#F59E0B', hotel, points: [wawel, kazimierz] }]} />);

    const line = screen.getByTestId('map-polyline');
    expect(line.props.coordinates).toHaveLength(4);
    expect(line.props.coordinates[0]).toEqual(line.props.coordinates[3]);
    expect(line.props.lineDashPattern).toEqual([8, 6]);
    expect(screen.getByText('Linie proste – szkic kolejności')).toBeTruthy();
    expect(screen.getAllByTestId('map-marker')).toHaveLength(3); // 2 atrakcje + hotel
  });
});
