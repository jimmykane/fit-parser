// CRC-16/ARC parameters and reference check vector (0xBB3D for ASCII "123456789"):
// https://reveng.sourceforge.io/crc-catalogue/16.htm#crc.cat.crc-16-arc
// Derive the table once from the encoder's bitwise recurrence using polynomial
// 0x8005 reflected to 0xA001, with a zero initial value and no final XOR.
const CRC_TABLE: number[] = []
for (let byte = 0; byte < 256; byte++) {
  let value = byte
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? (value >>> 1) ^ 0xA001 : value >>> 1
  }
  CRC_TABLE.push(value)
}

export function calculateFitCRC(bytes: Uint8Array): number {
  let value = 0
  for (let index = 0; index < bytes.length; index++) {
    value = (value >>> 8) ^ CRC_TABLE[(value ^ bytes[index]) & 0xFF]
  }
  return value
}

export function calculateFitCRCFromArrayLike(bytes: ArrayLike<number>): number {
  if (bytes instanceof Uint8Array) {
    return calculateFitCRC(bytes)
  }

  // Keep the encoder's ArrayLike numeric coercion and isolate the byte-array hot loop.
  let value = 0
  for (let index = 0; index < bytes.length; index++) {
    const mixed = value ^ bytes[index]
    value = (mixed >>> 8) ^ CRC_TABLE[mixed & 0xFF]
  }
  return value
}
