/// <reference types="jest" />
/**
 * Realistyczny przypadek z telefonu: strona e-biletu A4 wyrenderowana do JPEG w szerokości 1400 px
 * (react-native-pdf-thumbnail), z małym kodem QR (~3,5 cm) wśród tekstu i ramek.
 * Prawdziwe piksele, prawdziwy jsQR - bez atrap.
 */
import { Buffer } from 'buffer';
import QRCode from 'qrcode';
import * as jpeg from 'jpeg-js';
import { decodeQrFromImageBytes } from '../src/lib/qrDecoder';

const PAGE_W = 1400;
const PAGE_H = Math.round(PAGE_W * (297 / 210));
const CM = PAGE_W / 21;

function renderTicketPage(payload: string | null, qrSidePx: number, qrX: number, qrY: number, quality = 85): Buffer {
  const rgba = new Uint8Array(PAGE_W * PAGE_H * 4).fill(255);
  const setPx = (x: number, y: number, v: number) => {
    const i = (y * PAGE_W + x) * 4;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = v;
  };
  // "tekst" biletu: poziome paski w różnych miejscach strony
  for (let row = 0; row < 40; row++) {
    const y0 = 110 + row * 46;
    for (let y = y0; y < y0 + 12; y++) for (let x = 100; x < 100 + ((row * 97) % 800) + 260; x++) if ((x >> 3) % 3) setPx(x, y, 40);
  }
  if (payload) {
    const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
    const size = qr.modules.size;
    const scale = qrSidePx / (size + 8);
    for (let y = 0; y < qrSidePx; y++) {
      for (let x = 0; x < qrSidePx; x++) {
        const mx = Math.floor(x / scale) - 4;
        const my = Math.floor(y / scale) - 4;
        const dark = mx >= 0 && my >= 0 && mx < size && my < size && qr.modules.data[my * size + mx];
        setPx(qrX + x, qrY + y, dark ? 0 : 255);
      }
    }
  }
  return Buffer.from(jpeg.encode({ data: rgba, width: PAGE_W, height: PAGE_H }, quality).data);
}

const PAYLOAD = 'IC|20261120|WAW-KRK|WAGON:7|MIEJSCE:45|NR:IC-77812345';
const noDeadline = () => Date.now() + 60_000;

describe('kod QR ze strony PDF wyrenderowanej do obrazu', () => {
  test.each([
    ['mały kod 3,5 cm w prawym górnym rogu', 3.5, 1080, 120, 85],
    ['średni kod 5 cm na środku strony', 5, 520, 950, 85],
    ['mały kod przy mocnej kompresji JPEG', 3.5, 600, 1500, 60],
  ])('%s', async (_label, cm, x, y, quality) => {
    const page = renderTicketPage(PAYLOAD, Math.round((cm as number) * CM), x as number, y as number, quality as number);
    const res = await decodeQrFromImageBytes(page, noDeadline());
    expect(res?.text).toBe(PAYLOAD);
    expect(Buffer.from(res!.bytes).toString('utf8')).toBe(PAYLOAD);
  });

  test('strona bez kodu: brak wyniku (nic nie jest zmyślane)', async () => {
    const res = await decodeQrFromImageBytes(renderTicketPage(null, 0, 0, 0), noDeadline());
    expect(res).toBeNull();
  });

  test('po przekroczeniu limitu czasu odczyt kończy się bez wyniku', async () => {
    const page = renderTicketPage(PAYLOAD, Math.round(5 * CM), 520, 950);
    const res = await decodeQrFromImageBytes(page, Date.now() - 1);
    expect(res).toBeNull();
  });
});
