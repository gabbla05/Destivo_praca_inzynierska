import { Buffer } from 'buffer';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';
import PdfThumbnail from 'react-native-pdf-thumbnail';
import { qrToPngDataUrl } from './qrImage';
import { decodeQrFromImageBytes, DecodedQr } from './qrDecoder';
import { VaultManager, VaultFileReference } from './vaultManager';

/**
 * Odczyt kodu QR z biletu (P11) do widoku "Bilet w zasięgu ręki" i do PDF Offline Briefing.
 *
 * Pokazujemy wyłącznie kod faktycznie ODCZYTANY z biletu (jsQR), wygenerowany na nowo duży i ostry.
 * Gdy kodu nie ma (albo to Aztec / PDF417), użytkownik widzi oryginalny bilet.
 *
 * Skanowanie pracuje na WŁASNEJ odszyfrowanej kopii biletu, niezależnej od podglądu w oknie -
 * zamknięcie okna lub zmiana odcinka w trakcie skanowania nie przerywa odczytu.
 */

export interface TicketQrResult {
  /** Obraz PNG (data URL) z kodem wygenerowanym z odczytanej treści, albo null. */
  qrDataUrl: string | null;
}

export interface TicketFileLike {
  id?: string;
  name?: string;
  uri?: string;
  type?: string;
  createdAt?: string;
  encryptionVersion?: number;
}

/** Zdjęcie skalujemy przed analizą - dekodowanie 12 MP w JavaScript trwałoby zbyt długo. */
const IMAGE_SCAN_WIDTH = 1200;
/** Strona PDF renderowana do obrazu: A4 w tej szerokości daje ~5 px na moduł typowego kodu z biletu. */
const PDF_RENDER_WIDTH = 1400;
/** Kod jest zwykle na pierwszej stronie; drugą sprawdzamy dla biletów wielostronicowych. */
const PDF_MAX_PAGES = 2;
/** Górny limit czasu odczytu jednego biletu. */
const SCAN_TIME_LIMIT_MS = 25_000;

/** Wyniki rozstrzygnięte (kod odczytany albo na pewno brak) - tylko w pamięci, nie na dysku. */
const results = new Map<string, TicketQrResult>();
/** Odczyty w toku - drugie wywołanie dla tego samego biletu czeka na pierwsze zamiast skanować od nowa. */
const inFlight = new Map<string, Promise<TicketQrResult>>();

export async function detectTicketQr(file: TicketFileLike): Promise<TicketQrResult> {
  const key = file.uri;
  if (!key) return { qrDataUrl: null };

  const known = results.get(key) ?? inFlight.get(key);
  if (known) return known;

  const scan = scanTicket(file)
    .then((qr) => {
      // Nowy, duży kod z surowych bajtów odczytanych z biletu (dane binarne zostają 1:1)
      const content = qr && (qr.bytes.length ? qr.bytes : qr.text);
      const qrDataUrl = content ? qrToPngDataUrl(content, { width: 600, margin: 2 }) : null;
      const result = { qrDataUrl };
      results.set(key, result); // zapamiętujemy tylko wynik zakończonego odczytu
      return result;
    })
    .catch((error) => {
      // Błąd (np. odczytu pliku) NIE jest zapamiętywany - następne otwarcie skanuje ponownie
      console.warn('Destivo: nie udało się odczytać kodu QR z biletu:', error);
      return { qrDataUrl: null };
    })
    .finally(() => inFlight.delete(key));

  inFlight.set(key, scan);
  return scan;
}

async function scanTicket(file: TicketFileLike): Promise<DecodedQr | null> {
  const deadline = Date.now() + SCAN_TIME_LIMIT_MS;
  const base64 = await VaultManager.readFileAsBase64(toVaultReference(file));
  const kind = detectFileKind(Buffer.from(base64.slice(0, 16), 'base64'));
  if (kind === 'unknown') return null;

  const copyUri = await VaultManager.writeTemporaryFile(base64, kind);
  try {
    return kind === 'pdf'
      ? await scanPdfPages(copyUri, deadline)
      : await scanImage(copyUri, deadline);
  } finally {
    // Kopia to odszyfrowana treść biletu - usuwamy ją zawsze, także po błędzie
    VaultManager.deleteFile(copyUri).catch(() => undefined);
  }
}

/** Rodzaj pliku po sygnaturze (magic bytes) - nazwa pliku bywa bez rozszerzenia. */
export function detectFileKind(head: Uint8Array): 'pdf' | 'jpg' | 'png' | 'unknown' {
  if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) return 'pdf'; // %PDF
  if (head[0] === 0xff && head[1] === 0xd8) return 'jpg';
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'png';
  return 'unknown';
}

async function scanImage(uri: string, deadline: number) {
  const resized = await manipulateAsync(uri, [{ resize: { width: IMAGE_SCAN_WIDTH } }], {
    base64: true,
    compress: 0.95,
    format: SaveFormat.JPEG,
  });
  VaultManager.deleteFile(resized.uri).catch(() => undefined);
  if (!resized.base64) return null;
  return decodeQrFromImageBytes(Buffer.from(resized.base64, 'base64'), deadline);
}

/** E-bilety zwykle rysują kod wektorowo: renderujemy strony do obrazu i skanujemy je. */
async function scanPdfPages(pdfUri: string, deadline: number) {
  for (let page = 0; page < PDF_MAX_PAGES && Date.now() < deadline; page++) {
    let rendered: { uri: string };
    try {
      const options = { maxWidth: PDF_RENDER_WIDTH, quality: 95 };
      rendered = await PdfThumbnail.generate(pdfUri, page, options);
    } catch (error) {
      if (page > 0) return null; // PDF jednostronicowy - koniec stron
      throw error; // pierwsza strona musi się wyrenderować, inaczej to prawdziwy błąd
    }
    try {
      const image = await FileSystem.readAsStringAsync(rendered.uri, { encoding: 'base64' });
      const qr = await decodeQrFromImageBytes(Buffer.from(image, 'base64'), deadline);
      if (qr) return qr;
    } finally {
      VaultManager.deleteFile(rendered.uri).catch(() => undefined);
    }
  }
  return null;
}

const toVaultReference = (file: TicketFileLike): VaultFileReference => ({
  id: file.id || file.uri || '',
  name: file.name || 'bilet',
  uri: file.uri || '',
  type: file.type || '',
  createdAt: file.createdAt || '',
  encryptionVersion: file.encryptionVersion,
});

/**
 * Kody QR z biletów "tam" i "powrót" podróży do PDF Offline Briefing.
 */
export async function collectTripTicketQrCodes(
  transportData: any
): Promise<Array<{ leg: 'outbound' | 'return'; name: string; qrDataUrl: string }>> {
  let data = transportData;
  try {
    data = typeof transportData === 'string' ? JSON.parse(transportData || '{}') : transportData || {};
  } catch {
    return [];
  }
  const details = data.details || {};
  const legs: Array<{ leg: 'outbound' | 'return'; file: TicketFileLike | undefined }> = [
    { leg: 'outbound', file: details.outboundTicketFile || details.ticketFile || data.outboundTicketFile || data.ticketFile },
    { leg: 'return', file: details.returnTicketFile || data.returnTicketFile },
  ];

  const out: Array<{ leg: 'outbound' | 'return'; name: string; qrDataUrl: string }> = [];
  for (const { leg, file } of legs) {
    if (!file?.uri) continue;
    const { qrDataUrl } = await detectTicketQr(file);
    if (qrDataUrl) out.push({ leg, name: file.name || '', qrDataUrl });
  }
  return out;
}

/** Tylko do testów. */
export function __resetTicketQrCacheForTests() {
  results.clear();
  inFlight.clear();
}
