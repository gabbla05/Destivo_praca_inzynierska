import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import MapView, { Marker, Polyline, PROVIDER_DEFAULT } from 'react-native-maps';
import type { GeoPoint, MapCoordinate } from '../lib/routeOptimization';

/** Kolory dni - te same na mapie i w nagłówkach dni pod mapą. */
export const DAY_COLORS = ['#F59E0B', '#38BDF8', '#10B981', '#F472B6', '#A78BFA', '#F87171', '#FACC15'];

export interface MapDayRoute {
  key: string;
  color: string;
  /** Nocleg: start i koniec pętli dnia (null - dzień bez noclegu). */
  hotel: GeoPoint | null;
  /** Atrakcje w kolejności zwiedzania. */
  points: GeoPoint[];
  /** Przebieg po ulicach z serwera OSRM; brak - linia prosta (przerywana) między punktami. */
  path?: MapCoordinate[];
}

interface Props {
  days: MapDayRoute[];
  height?: number;
}

/**
 * Podgląd tras na mapie: każdy dzień to pętla hotel → atrakcje → hotel w kolorze dnia.
 * Gdy serwer OSRM podał przebieg trasy, linia biegnie ulicami; do tego czasu (albo bez serwera)
 * kolejne punkty łączy przerywana linia prosta - szkic kolejności.
 */
export const RouteMapPreview: React.FC<Props> = ({ days, height = 230 }) => {
  const located = (p: GeoPoint | null): p is GeoPoint =>
    Boolean(p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && !p.isUnresolved);

  const region = useMemo(() => {
    const all = days.flatMap((d) => [d.hotel, ...d.points]).filter(located);
    if (all.length === 0) return null;
    const lats = all.map((p) => p.lat);
    const lons = all.map((p) => p.lon);
    const pad = 1.3;
    return {
      latitude: (Math.min(...lats) + Math.max(...lats)) / 2,
      longitude: (Math.min(...lons) + Math.max(...lons)) / 2,
      latitudeDelta: Math.max(0.01, (Math.max(...lats) - Math.min(...lats)) * pad),
      longitudeDelta: Math.max(0.01, (Math.max(...lons) - Math.min(...lons)) * pad),
    };
  }, [days]);

  if (!region) return null;
  const allOnStreets = days.every(
    (d) => d.points.length === 0 || Boolean(d.path && d.path.length > 1)
  );
  const hotels = Array.from(
    new Map(days.map((d) => d.hotel).filter(located).map((h) => [`${h.lat},${h.lon}`, h])).values()
  );

  return (
    <View style={[styles.container, { height }]} testID="route-map-preview">
      <MapView provider={PROVIDER_DEFAULT} style={StyleSheet.absoluteFillObject} initialRegion={region} toolbarEnabled={false}>
        {days.map((day) => {
          const stops = day.points.filter(located);
          const loop = located(day.hotel) ? [day.hotel, ...stops, day.hotel] : stops;
          const onStreets = Boolean(day.path && day.path.length > 1);
          return (
            <React.Fragment key={day.key}>
              {loop.length > 1 && (
                <Polyline
                  coordinates={onStreets ? day.path! : loop.map((p) => ({ latitude: p.lat, longitude: p.lon }))}
                  strokeColor={day.color}
                  strokeWidth={onStreets ? 4 : 3}
                  lineDashPattern={onStreets ? undefined : [8, 6]}
                />
              )}
              {stops.map((p, index) => (
                <Marker key={`${day.key}-${p.id}`} coordinate={{ latitude: p.lat, longitude: p.lon }} title={p.title}>
                  <View style={[styles.stop, { backgroundColor: day.color }]}>
                    <Text style={styles.stopText}>{index + 1}</Text>
                  </View>
                </Marker>
              ))}
            </React.Fragment>
          );
        })}
        {hotels.map((h) => (
          <Marker key={`hotel-${h.lat},${h.lon}`} coordinate={{ latitude: h.lat, longitude: h.lon }} title={h.title}>
            <View style={styles.hotel}>
              <Text style={styles.hotelText}>H</Text>
            </View>
          </Marker>
        ))}
      </MapView>
      <View style={styles.legend} pointerEvents="none">
        <Text style={styles.legendText} testID="route-map-legend">
          {allOnStreets ? 'Trasy po ulicach (OSRM)' : 'Linie proste – szkic kolejności'}
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    borderRadius: 14,
    overflow: 'hidden',
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#1E293B',
  },
  stop: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 4,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#0F172A',
  },
  stopText: { color: '#0F172A', fontSize: 11, fontWeight: '900' },
  hotel: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: '#FFFFFF',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#0F172A',
  },
  hotelText: { color: '#0F172A', fontSize: 13, fontWeight: '900' },
  legend: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.8)',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  legendText: { color: '#E2E8F0', fontSize: 10, fontWeight: '700' },
});
