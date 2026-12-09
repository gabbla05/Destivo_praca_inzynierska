import jsQR from 'jsqr';
import * as jpeg from 'jpeg-js';
import * as UPNG from 'upng-js';

/**
 * Odczyt kodu QR z obrazu (zdjęcie biletu albo wyrenderowana strona PDF) w całości na telefonie.
 *
 * Dekodowanie działa w JavaScripcie, na tym samym wątku co interfejs. Dlatego:
 *  - wykonujemy tylko dwa przebiegi jsQR (pełna rozdzielczość i obraz pomniejszony 2x),
 *  - między przebiegami oddajemy sterowanie interfejsowi (ekran nie zamarza),
 *  - całość ma limit czasu - po nim zwracamy "brak kodu" zamiast wisieć.
 */

export interface DecodedQr {
  /** Treść kodu jako tekst. */
  text: string;
  /** Surowe bajty kodu - z nich generujemy kod na nowo (zachowuje dane binarne, np. podpis przewoźnika). */
  bytes: number[];
}

interface RgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

type Inversion = 'dontInvert' | 'attemptBoth';

/** Przebiegi od najtańszego do najdroższego w przeliczeniu na skuteczność. */
const PASSES: Array<{ scale: 1 | 0.5; inversion: Inversion }> = [
  // 1. typowy bilet: ciemny kod na jasnym tle, pełna rozdzielczość
  { scale: 1, inversion: 'dontInvert' },
  // 2. obraz pomniejszony 2x (uśrednia szum JPEG); próbujemy też kodu jasnego na ciemnym tle
  { scale: 0.5, inversion: 'attemptBoth' },
];

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function decodeQrFromImageBytes(
  bytes: Uint8Array,
  deadline: number
): Promise<DecodedQr | null> {
  const image = decodeToRgba(bytes);
  if (!image) return null;

  for (const pass of PASSES) {
    await yieldToUi();
    if (Date.now() > deadline) return null;

    const input = pass.scale === 1 ? image : downscaleByHalf(image);
    const options = { inversionAttempts: pass.inversion };
    const qr = jsQR(input.data, input.width, input.height, options);
    if (qr?.data || qr?.binaryData?.length) {
      return { text: qr.data, bytes: Array.from(qr.binaryData) };
    }
  }
  return null;
}

/** JPEG albo PNG -> piksele RGBA. Format rozpoznajemy po pierwszych bajtach, nie po nazwie pliku. */
export function decodeToRgba(bytes: Uint8Array): RgbaImage | null {
  try {
    if (bytes[0] === 0x89 && bytes[1] === 0x50) {
      const png = (UPNG as any).decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const rgba = new Uint8ClampedArray((UPNG as any).toRGBA8(png)[0]);
      return { data: rgba, width: png.width, height: png.height };
    }
    const jpg = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    return { data: new Uint8ClampedArray(jpg.data.buffer, jpg.data.byteOffset, jpg.data.length), width: jpg.width, height: jpg.height };
  } catch {
    return null;
  }
}

/** Pomniejszenie 2x ze średnią z bloku 2x2 (filtr pudełkowy) - wygładza szum i artefakty kompresji. */
function downscaleByHalf({ data, width, height }: RgbaImage): RgbaImage {
  const w = Math.floor(width / 2);
  const h = Math.floor(height / 2);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = ((2 * y) * width + 2 * x) * 4;
      const b = a + width * 4;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        out[o + c] = (data[a + c] + data[a + 4 + c] + data[b + c] + data[b + 4 + c]) >> 2;
      }
      out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}
