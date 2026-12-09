// jest.setup.js
// Mock AsyncStorage for Jest environment
// Ensure test env has valid Supabase variables to avoid runtime validation errors
process.env.EXPO_PUBLIC_SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || 'http://localhost';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || 'anonkey';

// Mock expo-crypto oparty na prawdziwej kryptografii Node (SHA-256, losowe bajty)
jest.mock('expo-crypto', () => {
  const nodeCrypto = require('crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    digestStringAsync: jest.fn(async (_alg, data) =>
      nodeCrypto.createHash('sha256').update(data).digest('hex')
    ),
    getRandomBytesAsync: jest.fn(async (length) => new Uint8Array(nodeCrypto.randomBytes(length))),
    getRandomBytes: jest.fn((length) => new Uint8Array(nodeCrypto.randomBytes(length))),
    randomUUID: jest.fn(() => nodeCrypto.randomUUID()),
  };
});

// Mock expo-secure-store (pamięć w procesie testów)
jest.mock('expo-secure-store', () => {
  const store = new Map();
  return {
    getItemAsync: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
    setItemAsync: jest.fn(async (key, value) => {
      store.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key) => {
      store.delete(key);
    }),
  };
});

// Mock AsyncStorage
const mockAsyncStorage = require('@react-native-async-storage/async-storage/jest/async-storage-mock');
jest.mock('@react-native-async-storage/async-storage', () => mockAsyncStorage);

// Mock PowerSync
jest.mock('@powersync/react-native', () => ({
  usePowerSync: () => ({
    execute: jest.fn().mockResolvedValue({ rows: [], array: [] }),
  }),
  PowerSyncDatabase: jest.fn().mockImplementation(() => ({
    execute: jest.fn().mockResolvedValue({ rows: [], array: [] }),
    init: jest.fn().mockResolvedValue(undefined),
  })),
  PowerSyncContext: {
    Provider: ({ children }) => children,
  },
  Table: jest.fn(),
  Schema: jest.fn(),
  column: { text: 'text', integer: 'integer', real: 'real' },
}));

// Mock react-native-safe-area-context
jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: jest.fn(() => ({ top: 0, bottom: 0, left: 0, right: 0 })),
    SafeAreaProvider: ({ children }) => children,
  };
});

// Mock expo-print
jest.mock('expo-print', () => ({
  printToFileAsync: jest.fn().mockImplementation(async ({ html }) => ({
    uri: 'file:///mock_cache/destivo_briefing.pdf',
    numberOfPages: 2,
    base64: 'JVBERi0xLjQK...',
  })),
  printAsync: jest.fn().mockResolvedValue(undefined),
}));

// Mock expo-task-manager
jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn(),
  isTaskDefined: jest.fn().mockReturnValue(true),
  isTaskRegisteredAsync: jest.fn().mockResolvedValue(true),
  unregisterAllTasksAsync: jest.fn().mockResolvedValue(undefined),
}));

// Mock expo-notifications
jest.mock('expo-notifications', () => ({
  setNotificationChannelAsync: jest.fn().mockResolvedValue(undefined),
  scheduleNotificationAsync: jest.fn().mockResolvedValue('test-notification-id-123'),
  cancelScheduledNotificationAsync: jest.fn().mockResolvedValue(undefined),
  dismissNotificationAsync: jest.fn().mockResolvedValue(undefined),
  dismissAllNotificationsAsync: jest.fn().mockResolvedValue(undefined),
  getPresentedNotificationsAsync: jest.fn().mockResolvedValue([]),
  addNotificationResponseReceivedListener: jest.fn().mockReturnValue({ remove: jest.fn() }),
  getLastNotificationResponseAsync: jest.fn().mockResolvedValue(null),
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  AndroidImportance: { HIGH: 4, MAX: 5 },
  SchedulableTriggerInputTypes: { DATE: 'date', TIME_INTERVAL: 'timeInterval' },
}));

// Mock expo-brightness
jest.mock('expo-brightness', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(true),
  getBrightnessAsync: jest.fn().mockResolvedValue(0.5),
  setBrightnessAsync: jest.fn().mockResolvedValue(undefined),
  restoreSystemBrightnessAsync: jest.fn().mockResolvedValue(undefined),
  requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  getPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
}));

// Mock @expo/vector-icons to prevent async font load state updates outside act(...)
jest.mock('@expo/vector-icons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  const MockIcon = (props) => React.createElement(Text, { testID: props.testID || 'mock-icon' }, props.name);
  return {
    Ionicons: MockIcon,
    MaterialIcons: MockIcon,
    FontAwesome: MockIcon,
    Feather: MockIcon,
    createIconSet: () => MockIcon,
  };
});

// Mock currencyService to prevent unmocked fetch network calls during tests
jest.mock('./src/lib/currencyService', () => {
  const actual = jest.requireActual('./src/lib/currencyService');
  return {
    ...actual,
    fetchLiveExchangeRates: jest.fn().mockResolvedValue({
      rates: actual.DEFAULT_EXCHANGE_RATES,
      lastUpdated: null,
      isLive: false,
      source: 'default',
    }),
  };
});



// Moduł natywny (Android PdfRenderer) - w testach zwraca stronę "wyrenderowaną" do pliku JPEG
jest.mock('react-native-pdf-thumbnail', () => ({
  __esModule: true,
  default: {
    generate: jest.fn(async (_path, page) => {
      if (page > 0) throw Object.assign(new Error('Page out of range'), { code: 'INVALID_PAGE' });
      return { uri: 'file:///cache/pdf-page-0.jpg', width: 1600, height: 2263 };
    }),
    generateAllPages: jest.fn(async () => []),
  },
}));


// Mapa (moduł natywny) - w testach zwykłe widoki, żeby dało się sprawdzić markery i linie tras
jest.mock('react-native-maps', () => {
  const React = require('react');
  const { View } = require('react-native');
  const make = (testID) => (props) => React.createElement(View, { testID, ...props });
  const MapView = make('map-view');
  return {
    __esModule: true,
    default: MapView,
    Marker: make('map-marker'),
    Polyline: make('map-polyline'),
    Circle: make('map-circle'),
    PROVIDER_DEFAULT: 'default',
    PROVIDER_GOOGLE: 'google',
  };
});
