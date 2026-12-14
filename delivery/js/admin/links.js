// Links mission - V8 mandate
// Handles link creation, expiry, revocation, and copy functionality
import { validatePin, isPinExpired } from './pin.js';

// State for managed links
let linksState = {
  links: [],
  currentPIN: null
};

// Create a new share link
export function createLink(fileId, pin, expiresInDays = 7) {
  if (!validatePin(pin)) throw new Error('PIN inválido');

  const expiry = new Date();
  expiry.setDate(expiry.getDate() + expiresInDays);

  const link = {
    id: 'link-' + Date.now(),
    fileId,
    pin,
    createdAt: new Date(),
    expiresAt: expiry,
    timesUsed: 0,
    maxUses: 10 // default limit
  };

  linksState.links.push(link);
  return link;
}

// Get link by PIN
export function getLinkByPin(pin) {
  if (!validatePin(pin)) return null;
  return linksState.links.find(l => l.pin === pin) || null;
}

// Increment use count for a link
export function incrementLinkUse(linkId) {
  const link = linksState.links.find(l => l.id === linkId);
  if (link) {
    link.timesUsed++;
    return link.timesUsed;
  }
  return 0;
}

// Check if link is still valid
export function isLinkValid(link) {
  if (!link) return false;
  if (isPinExpired(link.expiresAt)) return false;
  if (link.timesUsed >= link.maxUses) return false;
  return true;
}

// Revoke a link
export function revokeLink(linkId) {
  const index = linksState.links.findIndex(l => l.id === linkId);
  if (index !== -1) {
    linksState.links.splice(index, 1);
    return true;
  }
  return false;
}

// Set the current PIN for the session
export function setCurrentPin(pin) {
  if (validatePin(pin)) {
    linksState.currentPIN = pin;
    return true;
  }
  return false;
}

// Get current PIN
export function getCurrentPin() {
  return linksState.currentPIN;
}

// Clear current PIN
export function clearCurrentPin() {
  linksState.currentPIN = null;
}
