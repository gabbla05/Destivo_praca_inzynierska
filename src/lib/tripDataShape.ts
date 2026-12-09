/**
 * Jednolita struktura danych podróży zapisywanych w kolumnach JSON tabeli trips
 * (transport_data, lodging_data, attractions_data).
 *
 * Przed zapisem do bazy pozostawiane są wyłącznie pola, z których aplikacja korzysta.
 * Dane pomocnicze kreatora (np. ceny i warianty połączeń) oraz pola wyliczane podczas
 * wyświetlania osi czasu (isPast, isCurrent) nie trafiają do bazy danych.
 */

export const TRANSPORT_DETAIL_FIELDS = [
  'outboundDepartureLocation',
  'outboundDepartureTime',
  'outboundArrivalLocation',
  'outboundArrivalTime',
  'returnDepartureLocation',
  'returnDepartureTime',
  'returnArrivalLocation',
  'returnArrivalTime',
] as const;

const asObject = (value: any): Record<string, any> => {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof value === 'object' ? value : {};
};

const asArray = (value: any): any[] => (Array.isArray(value) ? value : []);

/** Opis pliku z sejfu: id, nazwa, typ, ścieżka do zaszyfrowanego pliku, data dodania, wersja szyfrowania. */
export const cleanVaultFile = (file: any) => {
  if (!file || typeof file !== 'object' || !file.uri) return null;
  return {
    id: file.id,
    name: file.name,
    type: file.type,
    uri: file.uri,
    createdAt: file.createdAt,
    ...(file.encryptionVersion != null ? { encryptionVersion: file.encryptionVersion } : {}),
  };
};

/** transport_data: rodzaj transportu oraz miejsca i godziny przejazdów wraz z biletami. */
export const cleanTransportData = (value: any) => {
  const transport = asObject(value);
  const details = asObject(transport.details);
  const cleanDetails: Record<string, any> = {};
  TRANSPORT_DETAIL_FIELDS.forEach((field) => {
    cleanDetails[field] = typeof details[field] === 'string' ? details[field] : '';
  });
  // ticketFile to starsza nazwa biletu w jedną stronę - zapisywany jest jako outboundTicketFile
  cleanDetails.outboundTicketFile = cleanVaultFile(
    details.outboundTicketFile || details.ticketFile || transport.outboundTicketFile || transport.ticketFile
  );
  cleanDetails.returnTicketFile = cleanVaultFile(details.returnTicketFile || transport.returnTicketFile);
  return {
    selectedOption: { type: transport.selectedOption?.type || transport.type || null },
    details: cleanDetails,
  };
};

/** lodging_data: adres noclegu i powiązane pliki z sejfu. */
export const cleanLodgingData = (value: any) => {
  const lodging = asObject(value);
  return {
    lodgingAddress: typeof lodging.lodgingAddress === 'string' ? lodging.lodgingAddress : '',
    vaultFiles: asArray(lodging.vaultFiles).map(cleanVaultFile).filter(Boolean),
  };
};

const cleanPoolAttraction = (item: any) => ({
  id: item?.id,
  name: item?.name,
  ...(item?.address != null ? { address: item.address } : {}),
  ...(item?.rating != null ? { rating: item.rating } : {}),
  ...(item?.imageUrl != null ? { imageUrl: item.imageUrl } : {}),
  ...(item?.lat != null ? { lat: item.lat } : {}),
  ...(item?.lon != null ? { lon: item.lon } : {}),
});

const cleanTimelineEvent = (event: any) => ({
  id: event?.id,
  type: event?.type,
  title: event?.title,
  ...(event?.subtitle != null ? { subtitle: event.subtitle } : {}),
  dateStr: event?.dateStr,
  ...(event?.timeStr != null ? { timeStr: event.timeStr } : {}),
  parsedDate: event?.parsedDate instanceof Date ? event.parsedDate.toISOString() : event?.parsedDate,
  isCompleted: Boolean(event?.isCompleted),
  ...(event?.lat != null ? { lat: event.lat } : {}),
  ...(event?.lon != null ? { lon: event.lon } : {}),
});

/** attractions_data: wybrane atrakcje, lista propozycji i plan dni (oś czasu). */
export const cleanAttractionsData = (value: any) => {
  const attractions = asObject(value);
  return {
    selected: asArray(attractions.selected).filter((name) => typeof name === 'string'),
    pool: asArray(attractions.pool).filter(Boolean).map(cleanPoolAttraction),
    customTimeline: asArray(attractions.customTimeline).filter(Boolean).map(cleanTimelineEvent),
  };
};
