/// <reference types="jest" />
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import {
  formatBriefingDate,
  getCurrencyInfo,
  prepareDayByDayPlan,
  generateBriefingHtml,
  generateOfflineTravelBriefingPdf,
  shareTravelBriefingPdf,
  printTravelBriefingDirectly,
  saveBriefingToVaultStorage,
  printVaultFile,
  BriefingTrip,
} from '../src/lib/offlineTravelBriefing';
import * as jpeg from 'jpeg-js';

const mockSecureEntries = new Map<string, string>();

// Mock expo-sharing
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(true),
  shareAsync: jest.fn().mockResolvedValue(true),
}));

// Mock expo-file-system/legacy
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file://mock_app_dir/',
  cacheDirectory: 'file://mock_cache/',
  getInfoAsync: jest.fn().mockResolvedValue({ exists: true }),
  makeDirectoryAsync: jest.fn().mockResolvedValue(true),
  copyAsync: jest.fn().mockResolvedValue(true),
  readAsStringAsync: jest.fn().mockResolvedValue('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
  writeAsStringAsync: jest.fn().mockResolvedValue(undefined),
  deleteAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('expo-crypto', () => ({
  randomUUID: () => 'mock-vault-uuid',
  getRandomBytesAsync: async (length: number) => new Uint8Array(length).fill(17),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureEntries.get(key) || null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureEntries.set(key, value);
  }),
}));

describe('Moduł Generatora Offline Travel Briefing (100% Offline)', () => {
  const sampleTrip: BriefingTrip = {
    id: 'trip-rome-101',
    trip_name: 'Rzymska Przygoda 2026',
    origin: 'Warszawa',
    destination: 'Rzym',
    start_date: '2026-10-10',
    end_date: '2026-10-15',
    transport_data: JSON.stringify({
      selectedOption: { type: 'flight' },
      details: {
        outboundDepartureLocation: 'Warszawa Chopin (WAW)',
        outboundArrivalLocation: 'Rzym Fiumicino (FCO)',
        outboundDepartureTime: '07:15',
        outboundArrivalTime: '09:40',
        returnDepartureLocation: 'Rzym Fiumicino (FCO)',
        returnArrivalLocation: 'Warszawa Chopin (WAW)',
        returnDepartureTime: '18:20',
        returnArrivalTime: '20:45',
      },
    }),
    lodging_data: JSON.stringify({
      type: 'hotel',
      lodgingAddress: 'Via del Corso 180, 00186 Roma RM, Włochy',
      vaultFiles: [
        {
          id: 'file-ryanair-1',
          name: 'Karta_pokladowa_Ryanair.pdf',
          type: 'PDF',
          uri: 'file://mock_app_dir/destivo_vault/ryanair.pdf',
        },
        {
          id: 'file-hotel-booking-2',
          name: 'Rezerwacja_Booking_Hotel.jpg',
          type: 'IMAGE',
          uri: 'file://mock_app_dir/destivo_vault/booking.jpg',
        },
      ],
    }),
    attractions_data: JSON.stringify({
      customTimeline: [
        {
          id: 'evt-1',
          title: 'Wylot z Warszawy do Rzymu',
          subtitle: 'Lotnisko Chopina • Terminal A',
          dateStr: '10.10.2026',
          timeStr: '07:15',
          type: 'DEPARTURE',
        },
        {
          id: 'evt-2',
          title: 'Zameldowanie w Hotelu',
          subtitle: 'Via del Corso 180',
          dateStr: '10.10.2026',
          timeStr: '12:00',
          type: 'LODGING',
        },
        {
          id: 'evt-3',
          title: 'Koloseum i Forum Romanum',
          subtitle: 'Bilety wstępu zarezerwowane',
          dateStr: '11.10.2026',
          timeStr: '10:00',
          type: 'ATTRACTION',
        },
        {
          id: 'evt-4',
          title: 'Watykan i Bazylika św. Piotra',
          subtitle: 'Zwiedzanie z przewodnikiem',
          dateStr: '12.10.2026',
          timeStr: '09:30',
          type: 'ATTRACTION',
        },
      ],
    }),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('1. Formatowanie dat i walut', () => {
    test('formatBriefingDate poprawnie formatuje daty YYYY-MM-DD na DD.MM.YYYY', () => {
      expect(formatBriefingDate('2026-10-10')).toBe('10.10.2026');
      expect(formatBriefingDate('10.10.2026')).toBe('10.10.2026');
      expect(formatBriefingDate(null)).toBe('Brak daty');
      expect(formatBriefingDate(undefined)).toBe('Brak daty');
    });

    test('getCurrencyInfo poprawnie rozpoznaje walutę destynacji', () => {
      expect(getCurrencyInfo('Rzym').code).toBe('EUR');
      expect(getCurrencyInfo('Londyn').code).toBe('GBP');
      expect(getCurrencyInfo('Nowy Jork').code).toBe('USD');
      expect(getCurrencyInfo('Praga').code).toBe('CZK');
      expect(getCurrencyInfo('Tokio').code).toBe('JPY');
      expect(getCurrencyInfo('Kraków').code).toBe('PLN');
      expect(getCurrencyInfo('Oslo').code).toBe('NOK');
      expect(getCurrencyInfo('Sztokholm').code).toBe('SEK');
      expect(getCurrencyInfo('Kopenhaga').code).toBe('DKK');
      expect(getCurrencyInfo('Reykjavik').code).toBe('ISK');
      expect(getCurrencyInfo('Stambuł').code).toBe('TRY');
      expect(getCurrencyInfo('Budapeszt').code).toBe('HUF');
      expect(getCurrencyInfo('Zurych').code).toBe('CHF');
    });

    test('getCurrencyInfo korzysta z dynamicznych kursów walut przekazanych w parametrze', () => {
      const customRates = { GBP: 5.34, EUR: 4.28, USD: 3.95 };
      const gbpInfo = getCurrencyInfo('Londyn', customRates);
      expect(gbpInfo.code).toBe('GBP');
      expect(gbpInfo.ratePln).toBe(5.34);

      const eurInfo = getCurrencyInfo('Rzym', customRates);
      expect(eurInfo.code).toBe('EUR');
      expect(eurInfo.ratePln).toBe(4.28);
    });
  });


  describe('3. Plan dzień po dniu (Itinerary)', () => {
    test('prepareDayByDayPlan grupuje wydarzenia z customTimeline chronologicznie według dat', () => {
      const attractions = JSON.parse(sampleTrip.attractions_data);
      const transport = JSON.parse(sampleTrip.transport_data);
      const lodging = JSON.parse(sampleTrip.lodging_data);

      const days = prepareDayByDayPlan(sampleTrip, attractions, transport, lodging);

      expect(days.length).toBe(3); // 10.10, 11.10, 12.10
      expect(days[0].dateStr).toBe('10.10.2026');
      expect(days[0].events.length).toBe(2);
      expect(days[0].events[0].time).toBe('07:15');
      expect(days[0].events[1].time).toBe('12:00');
    });

    test('prepareDayByDayPlan tworzy plan awaryjny gdy brak customTimeline', () => {
      const emptyAttractions = { selected: ['Panteon', 'Fontanna di Trevi'] };
      const transport = JSON.parse(sampleTrip.transport_data);
      const lodging = JSON.parse(sampleTrip.lodging_data);

      const days = prepareDayByDayPlan(sampleTrip, emptyAttractions, transport, lodging);

      expect(days.length).toBeGreaterThan(0);
      const allEvents = days.flatMap(d => d.events);
      expect(allEvents.some(e => e.type === 'DEPARTURE')).toBe(true);
      expect(allEvents.some(e => e.type === 'LODGING')).toBe(true);
      expect(allEvents.some(e => e.title === 'Panteon')).toBe(true);
      expect(allEvents.some(e => e.title === 'Fontanna di Trevi')).toBe(true);
      expect(allEvents.some(e => e.type === 'RETURN')).toBe(true);
    });
  });

  describe('4. Generowanie czystego HTML i dokumentu PDF (expo-print)', () => {
    test('P11: sekcja "Bilety" pojawia się tylko z kodami odczytanymi z biletów', async () => {
      const without = await generateBriefingHtml(sampleTrip, { language: 'pl' });
      expect(without).not.toContain('kody odczytane z Twoich biletów');

      const html = await generateBriefingHtml(sampleTrip, {
        language: 'pl',
        ticketQrCodes: [
          { leg: 'outbound', name: 'Bilet <PKP>.pdf', qrDataUrl: 'data:image/png;base64,QR1' },
          { leg: 'return', name: 'fake', qrDataUrl: 'javascript:alert(1)' },
        ],
      });
      expect(html).toContain('kody odczytane z Twoich biletów');
      expect(html).toContain('data:image/png;base64,QR1');
      expect(html).toContain('Bilet &lt;PKP&gt;.pdf');
      expect(html).not.toContain('javascript:alert(1)');
    });

    test('PDF nie ma kodu QR z podsumowaniem w nagłówku (usunięty po testach 1.0.9)', async () => {
      const html = await generateBriefingHtml(sampleTrip, { language: 'pl' });
      expect(html).not.toContain('PODSUMOWANIE PODRÓŻY');
      expect(html).not.toContain('header-qr-box');
      expect(html).not.toContain('OFFLINE PASS');
    });

    test('generateBriefingHtml generuje kompletny HTML ze wszystkimi danymi podróży', async () => {
      const html = await generateBriefingHtml(sampleTrip, { language: 'pl' });

      // Sprawdzamy kluczowe sekcje
      expect(html).toContain('DESTIVO • OFFLINE TRAVEL BRIEFING');
      expect(html).toContain('Rzymska Przygoda 2026');
      expect(html).toContain('Warszawa ➔ Rzym');
      expect(html).toContain('10.10.2026 – 15.10.2026');
      
      // Numery alarmowe (Rzym -> 112)
      expect(html).toContain('112');
      expect(html).toContain('Numery Alarmowe');
      expect(html).toContain('+48 22 523 8888');

      // Hotel i adres
      expect(html).toContain('Via del Corso 180');

      // Godziny lotów
      expect(html).toContain('07:15 ➔ 09:40');
      expect(html).toContain('Warszawa Chopin (WAW)');
      expect(html).toContain('Rzym Fiumicino (FCO)');

      // W dokumencie nie ma już uciążliwych sekcji plików ani rozciągniętych screenów (są drukowane osobno w Sejfie)
      expect(html).not.toContain('tickets-grid');
      expect(html).not.toContain('ticket-attachment-card');
      expect(html).not.toContain('Bilety i Dokumenty z Sejfu');

      // Plan dzień po dniu
      expect(html).toContain('Koloseum i Forum Romanum');
      expect(html).toContain('Watykan i Bazylika św. Piotra');

      // Zastrzeżenie o 100% offline
      expect(html).toContain('Dokument wygenerowany w 100% offline przez aplikację Destivo');
    });

    test('generateBriefingHtml generuje kompletny HTML w języku angielskim ze słownika translations', async () => {
      const html = await generateBriefingHtml(sampleTrip, { language: 'en' });

      // Sprawdzamy sekcje po angielsku
      expect(html).toContain('DESTIVO • OFFLINE TRAVEL BRIEFING');
      expect(html).toContain('Emergency Survival Document');
      expect(html).toContain('Emergency Numbers');
      expect(html).toContain('Police • Ambulance • Fire');
      expect(html).toContain('Operates without SIM or roaming.');
      expect(html).toContain('Lodging & Address');
      expect(html).toContain('Currency & Safety');
      expect(html).toContain('Transport & Flight / Train Schedule');
      expect(html).toContain('Outbound Journey');
      expect(html).toContain('Return Journey');
      expect(html).not.toContain('tickets-grid');
      expect(html).not.toContain('ticket-attachment-card');
      expect(html).toContain('Day-by-Day Itinerary');
      expect(html).toContain('100% Client-Side Offline Document');
      expect(html).toContain('Generated:');
    });

    test('generateBriefingHtml uwzględnia przekazane dynamiczne kursy walut w generowanym dokumencie', async () => {
      const html = await generateBriefingHtml(sampleTrip, {
        language: 'pl',
        exchangeRates: { EUR: 4.45 },
      });

      expect(html).toContain('EUR');
      expect(html).toContain('1 EUR ≈ 4.45 PLN');
    });

    test('generateOfflineTravelBriefingPdf wywołuje Print.printToFileAsync i zwraca uri', async () => {

      const result = await generateOfflineTravelBriefingPdf(sampleTrip, { language: 'pl' });

      expect(Print.printToFileAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          html: expect.stringContaining('DESTIVO • OFFLINE TRAVEL BRIEFING'),
        })
      );
      expect(result.uri).toBeTruthy();
      expect(result.html).toBeTruthy();
    });

    test('shareTravelBriefingPdf wywołuje Sharing.shareAsync z plikiem PDF', async () => {
      const success = await shareTravelBriefingPdf('file:///path/briefing.pdf', 'Rzymska Przygoda');

      expect(Sharing.shareAsync).toHaveBeenCalledWith(
        'file:///path/briefing.pdf',
        expect.objectContaining({
          mimeType: 'application/pdf',
          dialogTitle: expect.stringContaining('Rzymska Przygoda'),
        })
      );
      expect(success).toBe(true);
    });

    test('printTravelBriefingDirectly wywołuje Print.printAsync', async () => {
      await printTravelBriefingDirectly('<html><body>Test Print</body></html>');

      expect(Print.printAsync).toHaveBeenCalledWith({
        html: '<html><body>Test Print</body></html>',
      });
    });

    test('saveBriefingToVaultStorage szyfruje PDF przed zapisaniem go do katalogu Sejfu', async () => {
      const savedDoc = await saveBriefingToVaultStorage(
        'file:///temp/briefing.pdf',
        sampleTrip.id,
        sampleTrip.trip_name
      );

      expect(FileSystem.writeAsStringAsync).toHaveBeenCalledWith(
        'file://mock_app_dir/destivo_vault/mock-vault-uuid.vault',
        expect.any(String),
        { encoding: 'base64' }
      );
      expect(savedDoc).toBeTruthy();
      expect(savedDoc.type).toBe('PDF');
      expect(savedDoc.encryptionVersion).toBe(1);
      expect(savedDoc.name).toContain('Briefing_Rzymska_Przygoda_2026');
    });

    test('printVaultFile drukuje PDF z danych w pamięci (data URI), a nie ze ścieżki do pliku', async () => {
      const pdfFile = {
        id: 'pdf-1',
        name: 'bilet.pdf',
        type: 'PDF',
        uri: 'file://mock_app_dir/destivo_vault/bilet.pdf',
      };

      await printVaultFile(pdfFile);

      // Ścieżka do pliku powodowała awarię: plik tymczasowy znikał, zanim Android go wczytał
      expect(Print.printAsync).toHaveBeenCalledWith({
        uri: expect.stringMatching(/^data:application\/pdf;base64,.+/),
      });
      expect(FileSystem.readAsStringAsync).toHaveBeenCalledWith(
        'file://mock_app_dir/destivo_vault/bilet.pdf',
        { encoding: 'base64' }
      );
    });

    test('printVaultFile wywołuje Print.printAsync z szablonem HTML dla obrazu', async () => {
      const imgFile = {
        id: 'img-1',
        name: 'karta_pokladowa.png',
        type: 'IMAGE',
        uri: 'file://mock_app_dir/destivo_vault/karta.png',
      };

      await printVaultFile(imgFile);

      expect(Print.printAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          html: expect.stringContaining('DESTIVO VAULT • WYDRUK PLIKU'),
        })
      );
    });
  });
});
