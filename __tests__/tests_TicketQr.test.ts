/// <reference types="jest" />
// P11: kod QR pokazujemy tylko wtedy, gdy został faktycznie odczytany z biletu.

const mockManipulate = jest.fn();
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: (...args: any[]) => mockManipulate(...args),
  SaveFormat: { JPEG: 'jpeg', PNG: 'png' },
}));

const mockDecode = jest.fn();
jest.mock('../src/lib/qrDecoder', () => ({
  decodeQrFromImageBytes: (...args: any[]) => mockDecode(...args),
}));

const PDF_BYTES = Buffer.from('%PDF-1.4 bilet').toString('base64');
const JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]).toString('base64');

jest.mock('../src/lib/vaultManager', () => ({
  VaultManager: {
    readFileAsBase64: jest.fn(),
    writeTemporaryFile: jest.fn(async (_b64: string, ext: string) => `file:///cache/scan-copy.${ext}`),
    deleteFile: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: jest.fn().mockResolvedValue(Buffer.from('jpeg-page').toString('base64')),
}));

import { detectTicketQr, detectFileKind, __resetTicketQrCacheForTests } from '../src/lib/ticketQr';
import { VaultManager } from '../src/lib/vaultManager';
import PdfThumbnail from 'react-native-pdf-thumbnail';

const vault = VaultManager as jest.Mocked<typeof VaultManager>;
const decoded = (text: string) => ({ text, bytes: Array.from(Buffer.from(text)) });

describe('detectTicketQr', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __resetTicketQrCacheForTests();
    vault.readFileAsBase64.mockResolvedValue(JPG_BYTES);
    mockManipulate.mockResolvedValue({ uri: 'file:///cache/resized.jpg', base64: Buffer.from('jpg').toString('base64') });
    mockDecode.mockResolvedValue(null);
  });

  test('rodzaj pliku rozpoznawany po sygnaturze, nie po nazwie', () => {
    expect(detectFileKind(Buffer.from('%PDF-1.7'))).toBe('pdf');
    expect(detectFileKind(Buffer.from([0xff, 0xd8, 0xff]))).toBe('jpg');
    expect(detectFileKind(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe('png');
    expect(detectFileKind(Buffer.from('hello'))).toBe('unknown');
  });

  test('zdjęcie biletu: odczytany kod jest generowany na nowo, a kopie odszyfrowane są usuwane', async () => {
    mockDecode.mockResolvedValue(decoded('PKP-TICKET-123'));
    const res = await detectTicketQr({ uri: 'file:///vault/a.vault', name: 'Skan.jpg', type: 'IMAGE' });

    expect(res.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(mockManipulate).toHaveBeenCalledWith('file:///cache/scan-copy.jpg', [{ resize: { width: 1200 } }], expect.objectContaining({ base64: true }));
    expect(vault.deleteFile).toHaveBeenCalledWith('file:///cache/resized.jpg');
    expect(vault.deleteFile).toHaveBeenCalledWith('file:///cache/scan-copy.jpg');
  });

  test('PDF bez typu i rozszerzenia w nazwie rozpoznawany po zawartości i renderowany do obrazu', async () => {
    vault.readFileAsBase64.mockResolvedValue(PDF_BYTES);
    mockDecode.mockResolvedValue(decoded('FLIX-ORDER-998877'));
    const res = await detectTicketQr({ uri: 'file:///vault/f.vault', name: 'Bilet tam' });

    expect(res.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(PdfThumbnail.generate).toHaveBeenCalledWith('file:///cache/scan-copy.pdf', 0, expect.objectContaining({ maxWidth: 1400 }));
    expect(mockManipulate).not.toHaveBeenCalled();
    expect(vault.deleteFile).toHaveBeenCalledWith('file:///cache/pdf-page-0.jpg'); // obraz strony
    expect(vault.deleteFile).toHaveBeenCalledWith('file:///cache/scan-copy.pdf'); // odszyfrowana kopia
  });

  test('brak kodu w bilecie: wynik null, zapamiętany dla pliku', async () => {
    await detectTicketQr({ uri: 'file:///vault/d.vault', name: 'Skan.jpg' });
    const again = await detectTicketQr({ uri: 'file:///vault/d.vault', name: 'Skan.jpg' });
    expect(again.qrDataUrl).toBeNull();
    expect(vault.readFileAsBase64).toHaveBeenCalledTimes(1);
  });

  // Błąd z telefonu: porażka (np. plik usunięty w trakcie) była zapamiętywana do restartu aplikacji
  test('błąd odczytu NIE jest zapamiętywany - kolejna próba skanuje ponownie', async () => {
    vault.readFileAsBase64.mockRejectedValueOnce(new Error('File does not exist'));
    const first = await detectTicketQr({ uri: 'file:///vault/e.vault', name: 'Skan.jpg' });
    expect(first.qrDataUrl).toBeNull();

    mockDecode.mockResolvedValue(decoded('IC-77812345'));
    const second = await detectTicketQr({ uri: 'file:///vault/e.vault', name: 'Skan.jpg' });
    expect(second.qrDataUrl).toMatch(/^data:image\/png;base64,/);
  });

  // Błąd z telefonu: zamknięcie okna lub zmiana odcinka w trakcie uruchamiały drugie skanowanie
  test('równoczesne wywołania dla jednego biletu skanują tylko raz', async () => {
    mockDecode.mockResolvedValue(decoded('BOARDING-1'));
    const [a, b] = await Promise.all([
      detectTicketQr({ uri: 'file:///vault/g.vault', name: 'Karta.jpg' }),
      detectTicketQr({ uri: 'file:///vault/g.vault', name: 'Karta.jpg' }),
    ]);
    expect(a.qrDataUrl).toBe(b.qrDataUrl);
    expect(vault.readFileAsBase64).toHaveBeenCalledTimes(1);
  });

  test('plik, który nie jest ani PDF, ani obrazem, nie jest skanowany', async () => {
    vault.readFileAsBase64.mockResolvedValue(Buffer.from('to nie bilet').toString('base64'));
    const res = await detectTicketQr({ uri: 'file:///vault/h.vault', name: 'notatka' });
    expect(res.qrDataUrl).toBeNull();
    expect(vault.writeTemporaryFile).not.toHaveBeenCalled();
  });
});
