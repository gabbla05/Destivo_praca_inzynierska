import { cleanAttractionsData, cleanLodgingData, cleanTransportData } from '../src/lib/tripDataShape';

const ticket = { id: 'f1', name: 'bilet.pdf', type: 'application/pdf', uri: 'file:///vault/f1.vault', createdAt: '2026-12-01', encryptionVersion: 1, extra: 'x' };

describe('struktura danych zapisywanych w kolumnach JSON', () => {
  test('transport_data zawiera tylko rodzaj transportu, miejsca, godziny i bilety (bez cen z kreatora)', () => {
    const cleaned = cleanTransportData({
      selectedOption: { id: 'o1', type: 'train', provider: 'PKP', basePrice: 50, price: { min: 40, max: 60 } },
      customCost: 50,
      currency: 'PLN',
      details: { outboundDepartureTime: '07:15', outboundDepartureLocation: 'Kraków', ticketFile: ticket },
    });
    expect(cleaned.selectedOption).toEqual({ type: 'train' });
    expect(Object.keys(cleaned)).toEqual(['selectedOption', 'details']);
    expect(cleaned.details.outboundDepartureTime).toBe('07:15');
    expect(cleaned.details.returnArrivalTime).toBe('');
    // starsza nazwa ticketFile trafia do outboundTicketFile, bez dodatkowych pól
    expect(cleaned.details.outboundTicketFile).toEqual({
      id: 'f1', name: 'bilet.pdf', type: 'application/pdf', uri: 'file:///vault/f1.vault', createdAt: '2026-12-01', encryptionVersion: 1,
    });
    expect('ticketFile' in cleaned.details).toBe(false);
    expect(cleaned.details.returnTicketFile).toBeNull();
  });

  test('lodging_data zawiera tylko adres i pliki z sejfu', () => {
    const cleaned = cleanLodgingData({ type: 'hotel', cost: 300, lodgingAddress: 'ul. Floriańska 12', vaultFiles: [ticket, null] });
    expect(Object.keys(cleaned)).toEqual(['lodgingAddress', 'vaultFiles']);
    expect(cleaned.vaultFiles).toHaveLength(1);
  });

  test('oś czasu nie zapisuje pól wyliczanych przy wyświetlaniu (isPast, isCurrent)', () => {
    const cleaned = cleanAttractionsData(JSON.stringify({
      selected: ['Wawel'],
      pool: [{ id: 'p1', name: 'Wawel', lat: 50.05, lon: 19.93, temp: 1 }],
      customTimeline: [{ id: 'e1', type: 'ATTRACTION', title: 'Wawel', dateStr: '20-11-2026', timeStr: '10:00', parsedDate: '2026-11-20T09:00:00.000Z', isPast: true, isCurrent: false, isCompleted: false }],
    }));
    expect(cleaned.customTimeline[0]).not.toHaveProperty('isPast');
    expect(cleaned.customTimeline[0]).not.toHaveProperty('isCurrent');
    expect(cleaned.pool[0]).toEqual({ id: 'p1', name: 'Wawel', lat: 50.05, lon: 19.93 });
    expect(cleaned.selected).toEqual(['Wawel']);
  });
});
