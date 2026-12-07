// Shared by the REPL and its tests; no local card state is stored here.
export function parseAmount(value: string): bigint {
  if (!/^[0-9]+$/.test(value) || value.trim() !== value) {
    throw new Error("Amount must contain only ASCII digits (whole PLN)");
  }
  const amount = BigInt(value);
  if (amount <= 0n || amount > (1n << 256n) - 1n) {
    throw new Error("Amount must be positive and fit uint256");
  }
  return amount;
}

export function uuidToBytes16(uuid: string): string {
  if (uuid.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) {
    throw new Error("Use a full UUID, e.g. 550e8400-e29b-41d4-a716-446655440000");
  }
  const bytes = `0x${uuid.replaceAll("-", "").toLowerCase()}`;
  if (bytes === `0x${"0".repeat(32)}`) throw new Error("Zero UUID");
  return bytes;
}
