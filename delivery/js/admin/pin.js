// PIN enforcement - V8 mandate
// PIN contract: ^\d{6,12}$ - 6 to 12 digits, leading zeros allowed
// Frontend aligned with backend validation

// Validate PIN format
export function validatePin(pin) {
  if (pin === undefined || pin === null) return false;
  const pinStr = String(pin);
  return /^\d{6,12}$/.test(pinStr);
}

// Format PIN for display (preserve leading zeros, show masked)
export function formatPin(pin) {
  if (!validatePin(pin)) return 'INVÁLIDO';
  const pinStr = String(pin);
  // Mask middle digits: show first 2 and last 2, hide middle
  if (pinStr.length <= 4) return pinStr;
  return pinStr.slice(0, 2) + '*'.repeat(pinStr.length - 4) + pinStr.slice(-2);
}

// Check if PIN is expired
export function isPinExpired(pinExpiry) {
  if (!pinExpiry) return false;
  return new Date() > new Date(pinExpiry);
}

// Generate a random valid PIN
export function generatePin() {
  const length = Math.floor(Math.random() * 7) + 6; // 6-12
  let pin = '';
  for (let i = 0; i < length; i++) {
    pin += Math.floor(Math.random() * 10);
  }
  return pin;
}
