// src/screens/TripsListScreen.tsx
import { sumTripDays } from '../lib/tripStats';
import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  StatusBar,
  Alert,
  Image,
  ImageBackground,
  TextInput,
  RefreshControl,
  Keyboard,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usePowerSync } from '@powersync/react-native';
import { useAuthStore } from '../store/authStore';
import { useFocusEffect } from '@react-navigation/native';
import { supabase } from '../lib/supabase';
import { pushTripToCloud, deleteTripFromCloud, flushPendingTrips, getPendingTripIds } from '../lib/tripSync';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { translations } from '../i18n/translations';
import { Ionicons } from '@expo/vector-icons';
import { getGoogleApiKey } from '../lib/config';
import { capitalizeCity } from './TripCreator/Step1DestinationScreen';
import { SmartPackingModal } from '../components/SmartPackingModal';

interface TripRecord {
  id: string;
  title: string;
  origin: string;
  destination: string;
  start_date: string;
  end_date: string;
  transport_type?: string;
}

import { fetchGoogleCityPhoto } from '../lib/placesPhotoService';

export { parseTripDate } from '../lib/tripCollision';
import { parseTripDate } from '../lib/tripCollision';

export const isTripExpired = (trip: { start_date?: string; end_date?: string }, referenceDate: Date): boolean => {
  const endDate = parseTripDate(trip.end_date);
  if (endDate) {
    return endDate.getTime() < referenceDate.getTime();
  }
  const startDate = parseTripDate(trip.start_date);
  if (startDate) {
    return startDate.getTime() < referenceDate.getTime();
  }
  return false;
};

export const TripsListScreen = ({ navigation }: any) => {
  const { user, language } = useAuthStore();
  const t = translations[language].trips;
  const commonT = translations[language].common;
  const db = usePowerSync();
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [trips, setTrips] = useState<TripRecord[]>([]);
  const [activeTab, setActiveTab] = useState<'upcoming' | 'past'>('upcoming');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [cityPhotos, setCityPhotos] = useState<{ [cityKey: string]: string }>({});
  const [packingTrip, setPackingTrip] = useState<TripRecord | null>(null);
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    const showSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (e) => {
        setIsKeyboardVisible(true);
        setKeyboardHeight(e.endCoordinates?.height || 280);
      }
    );
    const hideSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        setIsKeyboardVisible(false);
        setKeyboardHeight(0);
      }
    );
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const cityPhotoCache = useRef<Map<string, string>>(new Map());

  const googleApiKey = getGoogleApiKey();

  const fetchTrips = async () => {
    try {
      setLoading(true);
      const userId = user?.id || 'guest';
      const tripsById = new Map<string, TripRecord>();
      let cloudLoadFailed = false;
      let cloudReturnedEmpty = false;

      // 1. Najpierw pobieramy z lokalnej bazy PowerSync SQLite (dostępne natychmiast offline)
      let localFullTrips: any[] = [];
      try {
        const result = await db.execute(
          `SELECT id, user_id, trip_name, origin, destination, start_date, end_date, transport_data, lodging_data, attractions_data, created_at
           FROM trips WHERE user_id = ? OR (user_id IN ('guest', 'guest-session') AND ?)
           ORDER BY start_date ASC`,
          [userId, user && !user.isGuest ? 1 : 0]
        );
        const localRows = ((result as any).array?.length > 0
          ? (result as any).array
          : (result.rows as any)?._array || (result.rows as any) || []) as any[];
        localFullTrips = localRows;
        localRows.forEach((trip: any) => {
          let transportType = 'flight';
          try {
            const raw = typeof trip.transport_data === 'string' ? JSON.parse(trip.transport_data || '{}') : (trip.transport_data || {});
            transportType = raw?.selectedOption?.type || trip.transport_type || 'flight';
          } catch {}

          tripsById.set(trip.id, {
            id: trip.id,
            title: trip.trip_name || trip.title || t.untitled,
            origin: trip.origin || '',
            destination: trip.destination || '',
            start_date: trip.start_date || '',
            end_date: trip.end_date || '',
            transport_type: transportType,
          });
        });
      } catch (localErr) {
        console.warn('TripsList: lokalny odczyt SQLite:', localErr);
      }

      // 2. Wczytujemy z trwałego cache AsyncStorage (odporność na brak bazy i restarty)
      try {
        const cachedStr = await AsyncStorage.getItem(`destivo_cached_trips_${userId}`);
        if (cachedStr) {
          const cached = JSON.parse(cachedStr);
          if (Array.isArray(cached)) {
            cached.forEach((trip: any) => {
              if (!tripsById.has(trip.id)) {
                tripsById.set(trip.id, {
                  id: trip.id,
                  title: trip.title || trip.trip_name || t.untitled,
                  origin: trip.origin || '',
                  destination: trip.destination || '',
                  start_date: trip.start_date || '',
                  end_date: trip.end_date || '',
                  transport_type: trip.transport_type || 'flight',
                });
              }
            });
          }
        }
      } catch {}

      // Natychmiastowe wyświetlenie lokalnych i zbuforowanych podróży (0ms oczekiwania)
      const initialLocalTrips = Array.from(tripsById.values());
      if (initialLocalTrips.length > 0) {
        setTrips(initialLocalTrips);
        setLoading(false);
      }

      // 3. Wczytujemy z chmury Supabase dla zalogowanego konta (zapewniając odświeżoną sesję)
      if (user && !user.isGuest && user.id) {
        try {
          let queryUserId = user.id;
          try {
            if (supabase?.auth?.getSession) {
              const sessionRes = await supabase.auth.getSession();
              if (sessionRes?.data?.session?.user?.id) {
                queryUserId = sessionRes.data.session.user.id;
              }
            }
          } catch {}

          // Najpierw wysyłamy zaległe zmiany zrobione offline - dopiero potem chmura jest aktualna
          await flushPendingTrips(db, queryUserId).catch(() => 0);
          const pendingIds = new Set(await getPendingTripIds(queryUserId).catch(() => [] as string[]));

          const { data, error } = await supabase
            .from('trips')
            .select('*')
            .eq('user_id', queryUserId)
            .order('start_date', { ascending: true });

          if (error) {
            cloudLoadFailed = true;
            console.warn('TripsList: błąd pobierania podróży z Supabase:', error);
          }

          if (!error && Array.isArray(data)) {
            cloudReturnedEmpty = data.length === 0;
            for (const trip of data) {
              const tripTitle = trip.title || trip.trip_name || t.untitled;
              let transportType = 'flight';
              try {
                const raw = typeof trip.transport_data === 'string' ? JSON.parse(trip.transport_data || '{}') : (trip.transport_data || {});
                transportType = raw?.selectedOption?.type || trip.transport_type || 'flight';
              } catch {}

              tripsById.set(trip.id, {
                id: trip.id,
                title: tripTitle,
                origin: trip.origin || '',
                destination: trip.destination || '',
                start_date: trip.start_date || '',
                end_date: trip.end_date || '',
                transport_type: transportType,
              });

              // Supabase jest źródłem prawdy, a lokalna baza kopią na czas braku sieci.
              // Wyjątek: podróż ze zmianami czekającymi na wysłanie - wtedy zostaje wersja lokalna.
              if (pendingIds.has(trip.id)) continue;
              try {
                let existingLocal: any = null;
                try {
                  const localRes = await db.execute('SELECT transport_data, lodging_data, attractions_data, packing_data FROM trips WHERE id = ? LIMIT 1', [trip.id]);
                  const rows = ((localRes as any)?.array || (localRes as any)?.rows?._array || (localRes as any)?.rows || []) as any[];
                  if (rows.length > 0) {
                    existingLocal = rows[0];
                  }
                } catch {}

                // Wiersze sprzed dodania kolumn transport_data / lodging_data mają je puste -
                // wtedy zostawiamy dane lokalne i uzupełniamy nimi chmurę.
                const cloudHasTransport = Boolean(trip.transport_data && trip.transport_data !== '{}');
                const cloudHasLodging = Boolean(trip.lodging_data && trip.lodging_data !== '{}');
                let needsBackfill = false;
                const finalTransportData = cloudHasTransport
                  ? trip.transport_data
                  : (existingLocal?.transport_data || JSON.stringify({ selectedOption: { type: trip.transport_type || 'flight' } }));
                if (!cloudHasTransport && existingLocal?.transport_data && existingLocal.transport_data !== '{}') needsBackfill = true;

                const finalLodgingData = cloudHasLodging
                  ? trip.lodging_data
                  : (existingLocal?.lodging_data || JSON.stringify({ lodgingAddress: trip.accommodation_address || '' }));
                if (!cloudHasLodging && existingLocal?.lodging_data && existingLocal.lodging_data !== '{}') needsBackfill = true;

                const finalAttractionsData = (trip.attractions_data && trip.attractions_data !== '{}')
                  ? trip.attractions_data
                  : (existingLocal?.attractions_data || '{}');

                // Podróż nie czeka na wysłanie, więc wersja z serwera jest najnowsza (mogła zostać zmieniona
                // na innym telefonie). Lokalna kopia jest używana tylko wtedy, gdy na serwerze nie ma planu.
                if ((!trip.attractions_data || trip.attractions_data === '{}') && existingLocal?.attractions_data && existingLocal.attractions_data !== '{}') {
                  needsBackfill = true;
                }
                const finalPackingData = trip.packing_data || existingLocal?.packing_data || null;
                if (!trip.packing_data && existingLocal?.packing_data) needsBackfill = true;

                await db.execute(
                  `INSERT OR REPLACE INTO trips (id, user_id, trip_name, origin, destination, start_date, end_date, transport_data, lodging_data, attractions_data, packing_data, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                  [
                    trip.id,
                    queryUserId,
                    tripTitle,
                    trip.origin || '',
                    trip.destination || '',
                    trip.start_date || '',
                    trip.end_date || '',
                    finalTransportData,
                    finalLodgingData,
                    finalAttractionsData,
                    finalPackingData,
                    trip.created_at || new Date().toISOString(),
                  ]
                );
                // Kopia osi czasu w AsyncStorage musi odpowiadać wersji z serwera, inaczej nadpisałaby nowszy plan
                AsyncStorage.setItem(`destivo_timeline_${trip.id}`, finalAttractionsData).catch(() => undefined);
                if (needsBackfill) pushTripToCloud(db, trip.id, queryUserId).catch(() => false);
              } catch {}
            }

            // 3b. Dwukierunkowa synchronizacja: dosłanie do Supabase podróży z lokalnej bazy SQLite,
            // które nie zostały jeszcze wysłane do chmury (np. po wcześniejszym błędzie lub utworzone offline)
            const remoteIds = new Set(data.map((t: any) => t.id));
            for (const localTrip of localFullTrips) {
              const isValidUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(localTrip.id);
              if (isValidUUID && !remoteIds.has(localTrip.id)) {
                // Podróż utworzona offline albo jako gość przed zalogowaniem: przypisujemy ją do konta
                // i wysyłamy cały wiersz (z transportem, noclegiem i planem)
                try {
                  await db.execute('UPDATE trips SET user_id = ? WHERE id = ?', [queryUserId, localTrip.id]);
                } catch {}
                if (await pushTripToCloud(db, localTrip.id, queryUserId)) {
                  remoteIds.add(localTrip.id);
                }
              }
            }
          }
        } catch (supErr) {
          console.warn('TripsList: błąd synchronizacji z Supabase:', supErr);
        }
      }

      // 4. Obsługa podróży gościa
      if (user?.isGuest || !user) {
        try {
          const storedTrips = await AsyncStorage.getItem('destivo-trips-guest');
          (storedTrips ? JSON.parse(storedTrips) : []).forEach((trip: any) => {
            if (!tripsById.has(trip.id)) {
              tripsById.set(trip.id, {
                id: trip.id,
                title: trip.title || trip.trip_name || t.untitled,
                origin: trip.origin || '',
                destination: trip.destination || '',
                start_date: trip.start_date || '',
                end_date: trip.end_date || '',
              });
            }
          });
        } catch {}
      }

      const mergedTrips = Array.from(tripsById.values());
      setTrips(mergedTrips);
      if (cloudLoadFailed && mergedTrips.length === 0) {
        Alert.alert(commonT.label_error, t.cloudLoadError);
      } else if (cloudReturnedEmpty && mergedTrips.length === 0 && user && !user.isGuest) {
        console.warn('TripsList: Supabase returned no trips for the authenticated account.');
        Alert.alert(commonT.label_error, t.cloudEmptyWarning);
      }

      // 5. Zapisujemy w trwałym cache, aby nigdy nie znikały
      try {
        await AsyncStorage.setItem(`destivo_cached_trips_${userId}`, JSON.stringify(mergedTrips));
      } catch {}
    } catch (e) {
      Alert.alert(commonT.label_error, t.loadError);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await fetchTrips();
  };

  useFocusEffect(
    React.useCallback(() => {
      fetchTrips();
    }, [user?.id])
  );

  // Zdjęcia miast wyłącznie z Google Places (z 7-dniową pamięcią w placesPhotoService).
  // Gdy zdjęcia nie ma, kafelek pokazuje placeholder.
  useEffect(() => {
    let cancelled = false;
    const fetchPhotosForTrips = async () => {
      const destinations = Array.from(new Set(trips.map((t) => t.destination.trim()).filter(Boolean)));
      const pending = destinations.filter((dest) => !cityPhotoCache.current.has(dest.toLowerCase()));
      if (pending.length === 0) return;

      const newPhotos: { [key: string]: string } = {};
      await Promise.all(
        pending.map(async (dest) => {
          const key = dest.toLowerCase();
          const photo = (await fetchGoogleCityPhoto(dest).catch(() => null)) || '';
          cityPhotoCache.current.set(key, photo);
          newPhotos[key] = photo;
        })
      );
      if (!cancelled) setCityPhotos((prev) => ({ ...prev, ...newPhotos }));
    };

    if (trips.length > 0) {
      fetchPhotosForTrips();
    }
    return () => {
      cancelled = true;
    };
  }, [trips, googleApiKey]);

  const getTripPhoto = (destination: string) => {
    const key = destination?.trim().toLowerCase() || '';
    return cityPhotos[key] || cityPhotoCache.current.get(key) || '';
  };

  const handleTripPress = (tripId: string) => {
    navigation.navigate('Timeline', { tripId });
  };

  const handleDeleteTrip = (tripId: string) => {
    Alert.alert(
      t.deleteTripTitle || (language === 'en' ? 'Delete trip' : 'Usuwanie podróży'),
      t.deleteTripMessage || (language === 'en' ? 'Are you sure you want to permanently delete this trip and all its data?' : 'Czy na pewno chcesz bezpowrotnie usunąć tę podróż i wszystkie jej dane?'),
      [
        { text: commonT.button_cancel || (language === 'en' ? 'Cancel' : 'Anuluj'), style: 'cancel' },
        {
          text: t.deleteTrip || (language === 'en' ? 'Delete trip' : 'Usuń podróż'),
          style: 'destructive',
          onPress: async () => {
            try {
              const userId = user?.id || 'guest';
              await db.execute('DELETE FROM trips WHERE id = ?', [tripId]);

              if (user && !user.isGuest) {
                // Bez sieci usunięcie z chmury zostaje zapamiętane i wykonane później
                await deleteTripFromCloud(tripId, user.id);
              }

              setTrips((prev) => {
                const updated = prev.filter((item) => item.id !== tripId);
                AsyncStorage.setItem(`destivo_cached_trips_${userId}`, JSON.stringify(updated)).catch(() => {});
                return updated;
              });
            } catch (err) {
              Alert.alert(commonT.label_error || (language === 'en' ? 'Error' : 'Błąd'), t.deleteTripError || (language === 'en' ? 'Could not delete the trip.' : 'Nie udało się usunąć podróży.'));
            }
          },
        },
      ]
    );
  };

  const formatDisplayDate = (dateStr: string) => {
    if (!dateStr) return '';
    const d = parseTripDate(dateStr);
    if (d) {
      const dd = String(d.getDate()).padStart(2, '0');
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const yyyy = d.getFullYear();
      return `${dd}.${mm}.${yyyy}`;
    }
    return dateStr;
  };

  const now = new Date();
  now.setHours(0, 0, 0, 0);

  const upcomingTrips = trips.filter((t) => !isTripExpired(t, now));
  const pastTrips = trips.filter((t) => isTripExpired(t, now));

  // Filtrowanie podróży wyszukiwarką po nazwie i destynacji
  const filterTrips = (list: TripRecord[]) => {
    if (!searchQuery.trim()) return list;
    const q = searchQuery.toLowerCase().trim();
    return list.filter(
      (trip) =>
        trip.title.toLowerCase().includes(q) ||
        trip.destination.toLowerCase().includes(q) ||
        trip.origin.toLowerCase().includes(q)
    );
  };

  const displayedUpcoming = filterTrips(upcomingTrips);
  const displayedPast = filterTrips(pastTrips);

  // Obliczanie statystyk dla archiwalnych podróży
  const uniquePlacesCount = new Set(pastTrips.map((t) => t.destination)).size;
  // Dni liczone włącznie (pn-śr = 3 dni)
  const totalDaysTraveled = sumTripDays(pastTrips);

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />

      {/* LOGO DESTIVO NA GÓRZE NA ŚRODKU (spójne z HomeScreen) */}
      <View style={styles.topLogoContainer}>
        <Image
          source={require('../../assets/logo/NapisKropkaBialy.png')}
          style={styles.topLogo}
          resizeMode="contain"
          testID="destivo-top-logo"
        />
      </View>

      <View style={styles.header}>
        <Text style={styles.headerTitle}>{t.title}</Text>
        <TouchableOpacity
          style={styles.addTripBtn}
          onPress={() => navigation?.navigate('TripCreator')}
          activeOpacity={0.8}
          testID="trips-add-trip-button"
        >
          <Ionicons name="add" size={18} color="#0F172A" />
          <Text style={styles.addTripBtnText}>{t.addTrip}</Text>
        </TouchableOpacity>
      </View>

      {/* ZAKŁADKI UPCOMING / ARCHIVED */}
      <View style={styles.tabContainer}>
        <TouchableOpacity 
          style={[styles.tabButton, activeTab === 'upcoming' && styles.tabButtonActive]} 
          onPress={() => setActiveTab('upcoming')}
          activeOpacity={0.8}
        >
          <Text style={[styles.tabText, activeTab === 'upcoming' && styles.tabTextActive]}>
            {t.upcoming}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity 
          style={[styles.tabButton, activeTab === 'past' && styles.tabButtonActive]} 
          onPress={() => setActiveTab('past')}
          activeOpacity={0.8}
        >
          <Text style={[styles.tabText, activeTab === 'past' && styles.tabTextActive]}>
            {t.archived}
          </Text>
        </TouchableOpacity>
      </View>

      {/* WYSZUKIWARKA POD ZAKŁADKAMI */}
      <View style={styles.searchContainer}>
        <Ionicons name="search-outline" size={18} color="#94A3B8" style={styles.searchIcon} />
        <TextInput
          style={styles.searchInput}
          placeholder={t.searchPlaceholder || (language === 'en' ? "Search trips by name..." : "Szukaj podróży po nazwie...")}
          placeholderTextColor="#94A3B8"
          value={searchQuery}
          onChangeText={setSearchQuery}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
        />
        {searchQuery.trim().length > 0 && (
          <TouchableOpacity 
            onPress={() => setSearchQuery('')}
            style={styles.clearSearchBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Ionicons name="close-circle" size={18} color="#94A3B8" />
          </TouchableOpacity>
        )}
      </View>

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color="#F59E0B" />
        </View>
      ) : trips.length === 0 ? (
        <View style={styles.centerBox}>
          <Text style={styles.emptyText}>{t.empty}</Text>
          <TouchableOpacity 
            style={styles.primaryButton}
            onPress={() => navigation?.navigate('TripCreator')}
            activeOpacity={0.8}
          >
            <Text style={styles.primaryButtonText}>{t.plan}</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <ScrollView 
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: isKeyboardVisible ? (Platform.OS === 'android' ? 240 : keyboardHeight + 40) : 40 }
          ]} 
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="none"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor="#F59E0B"
              colors={['#F59E0B']}
            />
          }
        >
          
          {/* ZAKŁADKA NADCHODZĄCE */}
          {activeTab === 'upcoming' && (
            <>
              {upcomingTrips.length === 0 ? (
                <View style={styles.centerBox}>
                  <Text style={styles.emptyText}>{t.noUpcoming}</Text>
                  <TouchableOpacity 
                    style={[styles.primaryButton, { marginBottom: 14 }]}
                    onPress={() => navigation?.navigate('TripCreator')}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.primaryButtonText}>{t.addTrip}</Text>
                  </TouchableOpacity>
                  {pastTrips.length > 0 && (
                    <TouchableOpacity 
                      style={styles.goToArchivedBtn}
                      onPress={() => setActiveTab('past')}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="archive-outline" size={18} color="#F59E0B" style={{ marginRight: 8 }} />
                      <Text style={styles.goToArchivedBtnText}>
                        {t.hasArchivedNotice?.replace('{{count}}', String(pastTrips.length)) || `${t.archived} (${pastTrips.length})`}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              ) : displayedUpcoming.length === 0 ? (
                <View style={styles.noResultsBox}>
                  <Ionicons name="search-outline" size={36} color="#64748B" style={{ marginBottom: 8 }} />
                  <Text style={styles.noResultsText}>
                    {t.noSearchResults || (language === 'en' ? 'No trips matching your search.' : 'Brak podróży pasujących do wyszukiwania.')}
                  </Text>
                </View>
              ) : (
                displayedUpcoming.map((trip) => {
                  const photoUri = getTripPhoto(trip.destination);
                  return (
                    <TouchableOpacity 
                      key={trip.id} 
                      style={styles.card}
                      activeOpacity={0.88}
                      onPress={() => handleTripPress(trip.id)}
                    >
                      {photoUri ? (
                        <Image 
                          source={{ uri: photoUri }}
                          style={styles.cardImage}
                          resizeMode="cover"
                        />
                      ) : (
                        <View style={[styles.cardImage, styles.cardImagePlaceholder]}>
                          <Ionicons name="map-outline" size={36} color="#64748B" />
                        </View>
                      )}
                      <View style={styles.cardScrim} />

                      <View style={styles.cardContent}>
                        {/* Pigułki na zdjęciu oraz przycisk usuwania */}
                        <View style={styles.cardTopRow}>
                          <View style={styles.cardTopLeft}>
                            <View style={styles.destinationPill}>
                              <Ionicons name="location" size={13} color="#F59E0B" style={{ marginRight: 4 }} />
                              <Text style={styles.destinationPillText} numberOfLines={1}>{capitalizeCity(trip.destination)}</Text>
                            </View>
                            <View style={styles.datePill}>
                              <Ionicons name="calendar-outline" size={12} color="#E2E8F0" style={{ marginRight: 4 }} />
                              <Text style={styles.datePillText}>
                                {formatDisplayDate(trip.start_date)} - {formatDisplayDate(trip.end_date)}
                              </Text>
                            </View>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <TouchableOpacity
                              style={styles.cardPackingBtn}
                              onPress={(e) => {
                                e?.stopPropagation?.();
                                setPackingTrip(trip);
                              }}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              activeOpacity={0.7}
                              testID={`trip-packing-btn-${trip.id}`}
                            >
                              <Ionicons name="briefcase-outline" size={15} color="#10B981" />
                            </TouchableOpacity>

                            <TouchableOpacity
                              style={styles.cardDeleteBtn}
                              onPress={(e) => {
                                e?.stopPropagation?.();
                                handleDeleteTrip(trip.id);
                              }}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              activeOpacity={0.7}
                              testID={`trip-delete-btn-${trip.id}`}
                            >
                              <Ionicons name="trash-outline" size={15} color="#F87171" />
                            </TouchableOpacity>
                          </View>
                        </View>

                        {/* Treść kafelka */}
                        <View style={styles.cardBottomRow}>
                          <Text style={styles.cardTitle} numberOfLines={2}>{trip.title}</Text>
                          <View style={styles.routeContainer}>
                            <Ionicons name="navigate-outline" size={14} color="#38BDF8" style={{ marginRight: 6 }} />
                            <Text style={styles.cardRoute}>
                              {(trip.origin ? capitalizeCity(trip.origin) : t.home)} ➔ {capitalizeCity(trip.destination)}
                            </Text>
                          </View>
                          <View style={styles.cardFooter}>
                            <Text style={styles.cardDate}>
                              {formatDisplayDate(trip.start_date)} - {formatDisplayDate(trip.end_date)}
                            </Text>
                            <View style={styles.arrowCircle}>
                              <Ionicons name="arrow-forward" size={14} color="#0F172A" />
                            </View>
                          </View>
                        </View>
                      </View>
                    </TouchableOpacity>
                  );
                })
              )}
            </>
          )}

          {/* ZAKŁADKA ARCHIWALNE */}
          {activeTab === 'past' && (
            <>
              {/* KARTA STATYSTYK */}
              <View style={styles.statsCard}>
                <Text style={styles.statsTitle}>{t.memories}</Text>
                <Text style={styles.statsSubtitle}>{t.memoriesDesc}</Text>
                <View style={styles.statsRow}>
                  <View style={styles.statCol}>
                    <Text style={styles.statValue}>{uniquePlacesCount}</Text>
                    <Text style={styles.statLabel}>{t.visited}</Text>
                  </View>
                  <View style={styles.statDivider} />
                  <View style={styles.statCol}>
                    <Text style={styles.statValue}>{totalDaysTraveled}</Text>
                    <Text style={styles.statLabel}>{t.days}</Text>
                  </View>
                </View>
              </View>

              {pastTrips.length === 0 ? (
                <View style={styles.centerBox}>
                  <Text style={styles.emptyText}>{t.noArchived}</Text>
                </View>
              ) : displayedPast.length === 0 ? (
                <View style={styles.noResultsBox}>
                  <Ionicons name="search-outline" size={36} color="#64748B" style={{ marginBottom: 8 }} />
                  <Text style={styles.noResultsText}>
                    {t.noSearchResults || (language === 'en' ? 'No trips matching your search.' : 'Brak podróży pasujących do wyszukiwania.')}
                  </Text>
                </View>
              ) : (
                displayedPast.map((trip) => {
                  const photoUri = getTripPhoto(trip.destination);
                  return (
                    <TouchableOpacity 
                      key={trip.id} 
                      style={styles.card}
                      activeOpacity={0.88}
                      onPress={() => handleTripPress(trip.id)}
                    >
                      {photoUri ? (
                        <Image 
                          source={{ uri: photoUri }}
                          style={styles.cardImage}
                          resizeMode="cover"
                        />
                      ) : (
                        <View style={[styles.cardImage, styles.cardImagePlaceholder]}>
                          <Ionicons name="map-outline" size={36} color="#64748B" />
                        </View>
                      )}
                      <View style={styles.cardScrim} />

                      <View style={styles.cardContent}>
                        <View style={styles.cardTopRow}>
                          <View style={styles.cardTopLeft}>
                            <View style={styles.destinationPill}>
                              <Ionicons name="location" size={13} color="#F59E0B" style={{ marginRight: 4 }} />
                              <Text style={styles.destinationPillText} numberOfLines={1}>{capitalizeCity(trip.destination)}</Text>
                            </View>
                            <View style={styles.datePill}>
                              <Ionicons name="checkmark-circle-outline" size={12} color="#10B981" style={{ marginRight: 4 }} />
                              <Text style={styles.datePillText}>
                                {formatDisplayDate(trip.start_date)} - {formatDisplayDate(trip.end_date)}
                              </Text>
                            </View>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <TouchableOpacity
                              style={styles.cardPackingBtn}
                              onPress={(e) => {
                                e?.stopPropagation?.();
                                setPackingTrip(trip);
                              }}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              activeOpacity={0.7}
                              testID={`trip-packing-btn-${trip.id}`}
                            >
                              <Ionicons name="briefcase-outline" size={15} color="#10B981" />
                            </TouchableOpacity>

                            <TouchableOpacity
                              style={styles.cardDeleteBtn}
                              onPress={(e) => {
                                e?.stopPropagation?.();
                                handleDeleteTrip(trip.id);
                              }}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              activeOpacity={0.7}
                              testID={`trip-delete-btn-${trip.id}`}
                            >
                              <Ionicons name="trash-outline" size={15} color="#F87171" />
                            </TouchableOpacity>
                          </View>
                        </View>

                        <View style={styles.cardBottomRow}>
                          <Text style={styles.cardTitle} numberOfLines={2}>{trip.title}</Text>
                          <View style={styles.routeContainer}>
                            <Ionicons name="navigate-outline" size={14} color="#38BDF8" style={{ marginRight: 6 }} />
                            <Text style={styles.cardRoute}>
                              {(trip.origin ? capitalizeCity(trip.origin) : t.home)} ➔ {capitalizeCity(trip.destination)}
                            </Text>
                          </View>
                          <View style={styles.cardActionRow}>
                            <Text style={styles.archivalButtonText}>{t.viewMemories}</Text>
                            <View style={styles.arrowCircle}>
                              <Ionicons name="arrow-forward" size={14} color="#0F172A" />
                            </View>
                          </View>
                        </View>
                      </View>
                    </TouchableOpacity>
                  );
                })
              )}
            </>
          )}

        </ScrollView>
      )}

      {/* MODAL DYNAMICZNEGO ASYSTENTA PAKOWANIA */}
      {packingTrip && (
        <SmartPackingModal
          visible={!!packingTrip}
          onClose={() => setPackingTrip(null)}
          tripId={packingTrip.id}
          destination={packingTrip.destination}
          startDate={packingTrip.start_date}
          endDate={packingTrip.end_date}
          transportType={packingTrip.transport_type}
        />
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0B1120' },
  
  // Logo Destivo na górze
  topLogoContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 8,
    paddingBottom: 4,
  },
  topLogo: {
    width: 120,
    height: 28,
  },

  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 6,
    paddingBottom: 10,
    backgroundColor: '#0B1120',
  },
  headerTitle: { color: '#FFFFFF', fontSize: 24, fontWeight: '800' },
  addTripBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F59E0B',
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 10,
    gap: 4,
  },
  addTripBtnText: {
    color: '#0F172A',
    fontSize: 13,
    fontWeight: '700',
  },
  
  // Zakładki
  tabContainer: { flexDirection: 'row', paddingHorizontal: 20, marginBottom: 12, gap: 10 },
  tabButton: { paddingVertical: 8, paddingHorizontal: 16, borderRadius: 20, borderWidth: 1, borderColor: '#1E293B', backgroundColor: '#111827' },
  tabButtonActive: { backgroundColor: 'rgba(56, 189, 248, 0.15)', borderColor: '#38BDF8' },
  tabText: { color: '#CBD5E1', fontSize: 13, fontWeight: '700' },
  tabTextActive: { color: '#38BDF8' },

  // Wyszukiwarka
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#111827',
    borderWidth: 1,
    borderColor: '#1E293B',
    borderRadius: 14,
    marginHorizontal: 20,
    marginBottom: 16,
    paddingHorizontal: 14,
    height: 44,
  },
  searchIcon: { marginRight: 8 },
  searchInput: { flex: 1, color: '#F8FAFC', fontSize: 14, height: '100%' },
  clearSearchBtn: { padding: 4 },

  centerBox: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20, marginTop: 40 },
  emptyText: { color: '#CBD5E1', fontSize: 15, marginBottom: 20 },
  primaryButton: { backgroundColor: '#F59E0B', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 12 },
  primaryButtonText: { color: '#0F172A', fontSize: 15, fontWeight: '700' },
  scrollContent: { paddingHorizontal: 20, paddingBottom: 40 },
  
  noResultsBox: { alignItems: 'center', justifyContent: 'center', paddingVertical: 40 },
  noResultsText: { color: '#CBD5E1', fontSize: 14 },

  // Kafelki podróży ze zdjęciem w tle (atrakcyjny wygląd)
  card: { 
    height: 180, 
    borderRadius: 20, 
    marginBottom: 16, 
    overflow: 'hidden', 
    borderWidth: 1, 
    borderColor: '#1E293B',
    backgroundColor: '#111827',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 6,
    position: 'relative',
  },
  cardImage: {
    ...StyleSheet.absoluteFillObject,
    width: '100%',
    height: '100%',
  },
  cardImagePlaceholder: {
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardScrim: { 
    ...StyleSheet.absoluteFillObject, 
    backgroundColor: 'rgba(11, 17, 32, 0.58)', 
  },
  cardContent: {
    flex: 1,
    justifyContent: 'space-between',
    padding: 14,
    zIndex: 2,
  },

  tabContentRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tabCountPill: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 10,
  },
  tabCountPillActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.25)',
  },
  tabCountText: {
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '700',
  },
  tabCountTextActive: {
    color: '#38BDF8',
  },

  goToArchivedBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.35)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 14,
    marginTop: 14,
  },
  goToArchivedBtnText: {
    color: '#F59E0B',
    fontSize: 13,
    fontWeight: '700',
  },

  cardTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', zIndex: 2 },
  cardTopLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, flexWrap: 'wrap' },
  cardPackingBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.4)',
    marginLeft: 6,
  },
  cardDeleteBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(248, 113, 113, 0.35)',
    marginLeft: 6,
  },
  destinationPill: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: 'rgba(11, 17, 32, 0.82)', 
    paddingHorizontal: 10, 
    paddingVertical: 5, 
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.3)',
  },
  destinationPillText: { color: '#F8FAFC', fontSize: 12, fontWeight: '700' },
  datePill: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: 'rgba(11, 17, 32, 0.82)', 
    paddingHorizontal: 10, 
    paddingVertical: 5, 
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#1E293B',
  },
  datePillText: { color: '#CBD5E1', fontSize: 11, fontWeight: '600' },

  cardBottomRow: { zIndex: 2 },
  cardTitle: { color: '#FFFFFF', fontSize: 20, fontWeight: '800', marginBottom: 4, letterSpacing: 0.3 },
  routeContainer: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  cardRoute: { color: '#E2E8F0', fontSize: 13, fontWeight: '600' },
  cardFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 },
  cardDate: { color: '#38BDF8', fontSize: 12, fontWeight: '700' },
  arrowCircle: { 
    width: 28, 
    height: 28, 
    borderRadius: 14, 
    backgroundColor: '#F59E0B', 
    justifyContent: 'center', 
    alignItems: 'center' 
  },
  arrowIcon: { color: '#0F172A', fontSize: 14, fontWeight: '900', lineHeight: 16 },

  cardActionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 },
  archivalButtonText: { color: '#F59E0B', fontSize: 13, fontWeight: '800' },

  // Karta statystyk
  statsCard: { backgroundColor: '#111827', borderRadius: 20, padding: 22, marginBottom: 20, borderWidth: 1, borderColor: '#1E293B', alignItems: 'center' },
  statsTitle: { color: '#FFFFFF', fontSize: 20, fontWeight: '800', marginBottom: 6 },
  statsSubtitle: { color: '#CBD5E1', fontSize: 13, textAlign: 'center', marginBottom: 18, paddingHorizontal: 10, lineHeight: 18 },
  statsRow: { flexDirection: 'row', width: '100%', justifyContent: 'center', alignItems: 'center' },
  statCol: { alignItems: 'center', flex: 1 },
  statValue: { color: '#F59E0B', fontSize: 24, fontWeight: '900' },
  statLabel: { color: '#CBD5E1', fontSize: 11, fontWeight: '700', letterSpacing: 1, marginTop: 4 },
  statDivider: { width: 1, height: 36, backgroundColor: '#1E293B' },
});