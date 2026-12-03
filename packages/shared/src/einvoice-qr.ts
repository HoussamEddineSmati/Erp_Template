export interface ZatcaQrInput {
  sellerName: string;
  vatNumber: string;
  timestampIso: string;
  totalWithVat: string;
  vatTotal: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const normalized = base64.trim();
  if (normalized.length === 0) {
    throw new Error('ZATCA TLV QR payload cannot be empty');
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) || normalized.length % 4 !== 0) {
    throw new Error('Invalid Base64 format in ZATCA TLV QR payload');
  }
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(normalized, 'base64'));
  }
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeTlvField(tag: number, rawValue: string): Uint8Array {
  if (tag < 1 || tag > 255) {
    throw new RangeError(`TLV tag must be between 1 and 255 (received ${tag})`);
  }
  if (rawValue.length === 0) {
    throw new RangeError(`ZATCA TLV tag ${tag} value cannot be empty`);
  }
  const valueBytes = textEncoder.encode(rawValue);
  if (valueBytes.length > 255) {
    throw new RangeError(
      `ZATCA TLV tag ${tag} UTF-8 byte length (${valueBytes.length}) exceeds 255 bytes`,
    );
  }

  const segment = new Uint8Array(2 + valueBytes.length);
  segment[0] = tag;
  segment[1] = valueBytes.length;
  segment.set(valueBytes, 2);
  return segment;
}

export function encodeZatcaTlvQr(input: ZatcaQrInput): string {
  const segments = [
    encodeTlvField(1, input.sellerName),
    encodeTlvField(2, input.vatNumber),
    encodeTlvField(3, input.timestampIso),
    encodeTlvField(4, input.totalWithVat),
    encodeTlvField(5, input.vatTotal),
  ];

  const totalLength = segments.reduce((sum, seg) => sum + seg.length, 0);
  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const seg of segments) {
    combined.set(seg, offset);
    offset += seg.length;
  }

  return encodeBytesToBase64(combined);
}

export function decodeZatcaTlvQr(base64: string): Record<number, string> {
  const bytes = decodeBase64ToBytes(base64);
  const result: Record<number, string> = {};
  let offset = 0;

  while (offset < bytes.length) {
    if (offset + 2 > bytes.length) {
      throw new Error('Truncated ZATCA TLV header in QR payload');
    }
    const tag = bytes[offset]!;
    const length = bytes[offset + 1]!;
    offset += 2;

    if (offset + length > bytes.length) {
      throw new Error(
        `Truncated ZATCA TLV value for tag ${tag}: expected ${length} bytes, remaining ${bytes.length - offset}`,
      );
    }

    const valueSlice = bytes.subarray(offset, offset + length);
    result[tag] = textDecoder.decode(valueSlice);
    offset += length;
  }

  return result;
}
