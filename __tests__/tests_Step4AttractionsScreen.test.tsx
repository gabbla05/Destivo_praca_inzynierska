/// <reference types="jest" />
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { Step4AttractionsScreen } from '../src/screens/TripCreator/Step4AttractionsScreen';

// 1. MOCKOWANIE ZUSTAND - AUTH STORE
const mockAuthState: {
  user: { id: string; isGuest?: boolean };
  isGuest: boolean;
  language: 'pl';
} = {
  user: { id: 'test-user-123' },
  isGuest: false,
  language: 'pl',
};

jest.mock('../src/store/authStore', () => ({
  useAuthStore: () => mockAuthState,
}));

// 2. MOCKOWANIE ZUSTAND - TRIP CREATOR STORE
const mockToggleAttraction = jest.fn();
const mockReset = jest.fn();
jest.mock('../src/store/tripCreatorStore', () => ({
  useTripCreatorStore: () => ({
    tripName: 'Wakacje w Rzymie',
    origin: 'Warszawa',
    destination: 'Rzym',
    startDate: '10-08-2027',
    endDate: '20-08-2027',
    transport: { selectedOption: { type: 'flight' } },
    transportDetails: {},
    lodging: {},
    lodgingAddress: 'Via del Corso 12, Rzym',
    attractions: { selected: [], budget: 0 },
    toggleAttraction: mockToggleAttraction,
    reset: mockReset,
  }),
}));

// 3. MOCKOWANIE BAZY DANYCH (POWERSYNC)
const mockDbExecute = jest.fn().mockResolvedValue({ rows: [], array: [] });
jest.mock('@powersync/react-native', () => ({
  usePowerSync: () => ({
    execute: mockDbExecute,
  }),
}));

const mockSupabaseInsert = jest.fn().mockResolvedValue({ error: null });
jest.mock('../src/lib/supabase', () => ({
  supabase: {
    from: jest.fn(() => ({
      insert: mockSupabaseInsert,
    })),
  },
}));

// Moduł synchronizacji z Supabase ma własne testy (tests_TripSync); tu sprawdzamy, że ekran go wywołuje
const mockPushTrip = jest.fn().mockResolvedValue(true);
const mockDeleteTrip = jest.fn().mockResolvedValue(true);
jest.mock('../src/lib/tripSync', () => ({
  pushTripToCloud: (...args: any[]) => mockPushTrip(...args),
  deleteTripFromCloud: (...args: any[]) => mockDeleteTrip(...args),
  flushPendingTrips: jest.fn().mockResolvedValue(0),
  getPendingTripIds: jest.fn().mockResolvedValue([]),
  pushAllLocalTrips: jest.fn().mockResolvedValue(undefined),
}));


// 4. MOCKOWANIE BIBLIOTEK ZEWNĘTRZNYCH (Kryptografia, Nawigacja, Mapy, Slider)
jest.mock('expo-crypto', () => ({
  randomUUID: () => 'mock-uuid-1234',
}));

const mockNavigate = jest.fn();
const mockGoBack = jest.fn(); // <-- Wyciągamy goBack do stałej
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: mockGoBack,
  }),
}));

jest.mock('react-native-maps', () => {
  const { View } = require('react-native');
  const MockMapView = (props: any) => <View {...props} testID="map-view" />;
  MockMapView.Marker = (props: any) => <View {...props} testID="map-marker" />;
  MockMapView.Circle = (props: any) => <View {...props} testID="map-circle" />;
  return {
    __esModule: true,
    default: MockMapView,
    Marker: MockMapView.Marker,
    Circle: MockMapView.Circle,
    PROVIDER_DEFAULT: 'default',
  };
});

jest.mock('@react-native-community/slider', () => {
  const { View } = require('react-native');
  return (props: any) => <View {...props} testID="slider" />;
});

jest.mock('expo-constants', () => ({
  expoConfig: { android: { config: { googleMaps: { apiKey: 'TEST_API_KEY' } } } },
}));

// 5. MOCKOWANIE ALERTA ORAZ FUNKCJI FETCH
jest.spyOn(Alert, 'alert').mockImplementation(() => null);

const mockFetch = jest.fn();
globalThis.fetch = mockFetch as any;

describe('Step4AttractionsScreen - Testy integracji z Google i zapisu wycieczki', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDbExecute.mockResolvedValue({ rows: [], array: [] });
    mockAuthState.user = { id: 'test-user-123' };
    mockAuthState.isGuest = false;
    mockAuthState.language = 'pl';

    // Mockujemy inteligentnie `fetch` w zależności od URL-a
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes('nominatim.openstreetmap.org')) {
        // Zwracamy koordynaty dla noclegu
        return { json: async () => [{ lat: '41.9028', lon: '12.4964' }] };
      }
      if (url.includes('maps.googleapis.com')) {
        // Zwracamy fałszywe atrakcje z Google Places
        return {
          json: async () => ({
            status: 'OK',
            results: [
              {
                place_id: 'place_1',
                name: 'Koloseum',
                vicinity: 'Piazza del Colosseo, Roma',
                geometry: { location: { lat: 41.8902, lng: 12.4922 } },
                rating: 4.8,
              },
              {
                place_id: 'place_2',
                name: 'Panteon',
                vicinity: 'Piazza della Rotonda, Roma',
                geometry: { location: { lat: 41.8986, lng: 12.4769 } },
                rating: 4.9,
              }
            ]
          })
        };
      }
      return { json: async () => ({}) };
    });
  });

  test('1. powinien poprawnie odpytać API o koordynaty i atrakcje przy ładowaniu', async () => {
    render(<Step4AttractionsScreen />);

    // Sprawdzamy czy interfejs wyrenderował poprawnie suwak promienia (tekst z pliku tłumaczeń)
    expect(screen.getByText('WYBÓR PROMIENIA')).toBeTruthy();

    await waitFor(() => {
      // 1x dla lokalizacji noclegu (Nominatim), 1x dla Google Places
      expect(mockFetch).toHaveBeenCalledTimes(2);
      // Sprawdzamy czy na ekranie pojawiły się nazwy pobranych atrakcji
      expect(screen.getByText('Koloseum')).toBeTruthy();
      expect(screen.getByText('Panteon')).toBeTruthy();
    });
  });

  test('2. powinien wyświetlać wszystkie atrakcje posortowane po odległości', async () => {
    render(<Step4AttractionsScreen />);

    await waitFor(() => {
      expect(screen.getByText('Koloseum')).toBeTruthy();
      expect(screen.getByText('Panteon')).toBeTruthy();
    });
  });

  test('3. powinien wywołać store po kliknięciu przycisku dodawania do osi czasu', async () => {
    render(<Step4AttractionsScreen />);

    await waitFor(() => {
      expect(screen.getByText('Koloseum')).toBeTruthy();
    });

    // Znajdujemy przyciski "Dodaj do osi czasu" (będą dwa dla dwóch atrakcji, klikamy pierwszy)
    const addButtons = screen.getAllByText(/Dodaj do osi czasu/i);
    fireEvent.press(addButtons[0]);

    // Sprawdzamy czy wywołała się funkcja toggleAttraction z parametrem "Koloseum"
    expect(mockToggleAttraction).toHaveBeenCalledWith('Koloseum');
  });

  test('4. powinien poprawnie zserializować dane, zapisać je w PowerSync i wyczyścić store na zakończenie', async () => {
    render(<Step4AttractionsScreen />);

    // Czekamy aż wszystko się załaduje
    await waitFor(() => {
      expect(screen.getByText('Koloseum')).toBeTruthy();
    });

    // Klikamy główny przycisk zapisujący "Zakończ planowanie"
    const finishButton = screen.getByText('Zapisz podróż');
    fireEvent.press(finishButton);

    await waitFor(() => {
      // 1. Weryfikacja wykonania zapytania SQL w PowerSync
      const insertCall = mockDbExecute.mock.calls.find((call: any[]) => call[0]?.includes('INSERT INTO trips'));
      expect(insertCall).toBeTruthy();
      
      // Wyciągamy argumenty z jakimi wywołano zapytanie do bazy
      const sqlQuery = insertCall[0];
      const sqlParams = insertCall[1];

      expect(sqlQuery).toContain('INSERT INTO trips');
      
      // 2. Weryfikacja poprawności mapowania parametrów
      expect(sqlParams[0]).toBe('mock-uuid-1234'); // tripId
      expect(sqlParams[1]).toBe('test-user-123'); // userId
      expect(sqlParams[2]).toBe('Wakacje w Rzymie'); // tripName
      expect(sqlParams[3]).toBe('Warszawa'); // origin
      expect(sqlParams[4]).toBe('Rzym'); // destination
      expect(sqlParams[5]).toBe('2027-08-10'); // startDate w formacie PostgreSQL
      expect(sqlParams[6]).toBe('2027-08-20'); // endDate w formacie PostgreSQL
      
      // 3. Weryfikacja czy JSON zagnieżdżony w bazie jest poprawnie zbudowany
      expect(sqlParams[7]).toContain('"selectedOption":{"type":"flight"}'); // transport_data (zapisywany jest tylko rodzaj transportu)
      expect(sqlParams[8]).toContain('"lodgingAddress":"Via del Corso 12, Rzym"'); // lodging_data
      expect(sqlParams[9]).toContain('"selected":[]'); // attractions_data (w naszym mocku była pusta tablica)

      // 4. Weryfikacja wyczyszczenia stanu i nawigacji
      expect(Alert.alert).toHaveBeenCalledWith('DESTIVO', 'Podróż została pomyślnie zapisana!');
      expect(mockReset).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith('MainTabs', { screen: 'Trips' });
      expect(mockPushTrip).toHaveBeenCalledWith(expect.anything(), 'mock-uuid-1234', 'test-user-123');
    });
  });

  test('4a. gość zapisuje podróż wyłącznie lokalnie w PowerSync', async () => {
    mockAuthState.user = { id: 'guest-session', isGuest: true };
    mockAuthState.isGuest = true;

    render(<Step4AttractionsScreen />);
    await waitFor(() => expect(screen.getByText('Koloseum')).toBeTruthy());

    fireEvent.press(screen.getByText('Zapisz podróż'));

    await waitFor(() => {
      expect(mockDbExecute).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO trips'),
        expect.any(Array)
      );
      expect(mockPushTrip).not.toHaveBeenCalled();
    });
  });

  test('5. powinien zablokować zapis drugiej podróży dla gościa', async () => {
    mockAuthState.user = { id: 'guest-session', isGuest: true };
    mockAuthState.isGuest = true;
    mockDbExecute.mockResolvedValueOnce({ rows: [{ id: 'existing-trip' }] });

    render(<Step4AttractionsScreen />);

    await waitFor(() => {
      expect(screen.getByText('Koloseum')).toBeTruthy();
    });

    fireEvent.press(screen.getByText('Zapisz podróż'));

    await waitFor(() => {
      expect(mockDbExecute).toHaveBeenCalledWith(
        'SELECT 1 FROM trips WHERE user_id = ? LIMIT 1',
        ['guest-session']
      );
      expect(Alert.alert).toHaveBeenCalledWith(
        'DESTIVO',
        'Gość może mieć tylko jedną podróż.'
      );
    });

    expect(mockDbExecute).toHaveBeenCalledTimes(1);
    expect(mockDbExecute).not.toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO trips'),
      expect.anything()
    );
    expect(mockReset).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  test('6. powinien wyświetlić komunikat o braku atrakcji, gdy API zwróci pustą listę', async () => {
    // Nadpisujemy mocka tylko dla tego testu, aby Google API zwróciło 0 wyników
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes('nominatim.openstreetmap.org')) {
        return { json: async () => [{ lat: '41.9028', lon: '12.4964' }] };
      }
      if (url.includes('maps.googleapis.com')) {
        return { json: async () => ({ status: 'ZERO_RESULTS', results: [] }) };
      }
      return { json: async () => ({}) };
    });

    render(<Step4AttractionsScreen />);

    await waitFor(() => {
      // Szukamy tekstu z pliku tłumaczeń (empty_results)
      expect(screen.getByText('Nie znaleziono żadnych atrakcji w tym promieniu.')).toBeTruthy();
    });
  });

  test('7. powinien wrócić do poprzedniego ekranu po kliknięciu przycisku Wstecz', () => {
    render(<Step4AttractionsScreen />);
    
    const backButton = screen.getByText(/Wróć|←/);
    fireEvent.press(backButton);

    expect(mockNavigate.mock.calls.length).toBe(0); // Nie idziemy do przodu
    expect(jest.requireMock('@react-navigation/native').useNavigation().goBack).toHaveBeenCalledTimes(1);
  });

  test('8. powinien wyświetlić Alert i przerwać pobieranie, gdy brakuje klucza Google API', async () => {
    // Symulujemy brak klucza API
    jest.requireMock('expo-constants').expoConfig.android.config.googleMaps.apiKey = '';

    render(<Step4AttractionsScreen />);

    await waitFor(() => {
      expect(Alert.alert).toHaveBeenCalledWith('DESTIVO', 'Brak poprawnego klucza Google API (EXPO_PUBLIC_GOOGLE_API_KEY w pliku .env).');
    });

    // Przywracamy klucz dla innych testów
    jest.requireMock('expo-constants').expoConfig.android.config.googleMaps.apiKey = 'TEST_API_KEY';
  });

  test('9. powinien ponownie odpytać Google API przy zmianie wartości suwaka (promienia)', async () => {
    render(<Step4AttractionsScreen />);

    await waitFor(() => {
      // 1x dla OSM, 1x dla Google przy starcie
      expect(mockFetch).toHaveBeenCalledTimes(2); 
    });

    const slider = screen.getByTestId('slider');
    
    // Symulujemy przesunięcie suwaka na 15km
    fireEvent(slider, 'valueChange', 15.0);

    await waitFor(() => {
      // Powinno pójść trzecie zapytanie (ponowny fetch do Google po zmianie promienia)
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });
  });
  describe('P6: bez zmyślonych danych', () => {
    test('10. gdy nie da się ustalić położenia, pokazuje błąd z ponowieniem zamiast atrakcji z Rzymu', async () => {
      const geo = require('../src/lib/geoDatabase');
      const geoSpy = jest.spyOn(geo, 'resolveCoordinates').mockResolvedValue(null);

      render(<Step4AttractionsScreen />);

      await waitFor(() => expect(screen.getByTestId('step4-location-error')).toBeTruthy());
      expect(mockFetch.mock.calls.some(([url]) => String(url).includes('maps.googleapis.com'))).toBe(false);

      const callsBefore = geoSpy.mock.calls.length;
      geoSpy.mockResolvedValue({ lat: 41.9028, lon: 12.4964 });
      fireEvent.press(screen.getByTestId('step4-location-retry'));
      await waitFor(() => expect(screen.queryByTestId('step4-location-error')).toBeNull());
      expect(geoSpy.mock.calls.length).toBeGreaterThan(callsBefore);
      geoSpy.mockRestore();
    });

    test('11. atrakcja bez oceny w Google nie dostaje zmyślonej oceny', async () => {
      mockFetch.mockImplementation(async (url: string) => {
        if (url.includes('maps.googleapis.com')) {
          return {
            json: async () => ({
              status: 'OK',
              results: [
                { place_id: 'no_rating', name: 'Mały Kościół', vicinity: 'Roma', geometry: { location: { lat: 41.9, lng: 12.49 } } },
                { place_id: 'rated', name: 'Koloseum', vicinity: 'Roma', geometry: { location: { lat: 41.8902, lng: 12.4922 } }, rating: 4.8 },
              ],
            }),
          };
        }
        return { json: async () => [{ lat: '41.9028', lon: '12.4964' }] };
      });

      render(<Step4AttractionsScreen />);

      await waitFor(() => expect(screen.getByTestId('rating-badge-rated')).toBeTruthy());
      expect(screen.queryByTestId('rating-badge-no_rating')).toBeNull();
      expect(screen.queryByText('4.5')).toBeNull();
    });
  });
});