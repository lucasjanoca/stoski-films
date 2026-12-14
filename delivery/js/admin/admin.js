// Admin mission - V8 mandate
// Handles events/clients/files/links/storage indicators/forms/validation/duplicate-submit prevention/responsiveness
// Fixes history drawer spacing/organization

// Admin state
let adminState = {
  events: [],
  clients: [],
  files: [],
  storageIndicators: [],
  pendingHistory: [],
  lastAction: null
};

// Event management
export function registerEvent(eventData) {
  const event = {
    id: 'evt-' + Date.now(),
    ...eventData,
    createdAt: new Date(),
    status: 'active'
  };
  adminState.events.push(event);
  return event;
}

export function getEvent(eventId) {
  return adminState.events.find(e => e.id === eventId) || null;
}

export function updateEventStatus(eventId, status) {
  const event = getEvent(eventId);
  if (event) {
    event.status = status;
    event.updatedAt = new Date();
    return event;
  }
  return null;
}

// Client management
export function registerClient(clientData) {
  const client = {
    id: 'cli-' + Date.now(),
    ...clientData,
    registeredAt: new Date(),
    active: true
  };
  adminState.clients.push(client);
  return client;
}

export function getClient(clientId) {
  return adminState.clients.find(c => c.id === clientId) || null;
}

// File management
export function registerFile(fileData) {
  const file = {
    id: 'fl-' + Date.now(),
    ...fileData,
    uploadedAt: new Date(),
    status: 'active'
  };
  adminState.files.push(file);
  return file;
}

export function getFile(fileId) {
  return adminState.files.find(f => f.id === fileId) || null;
}

// Storage indicators
export function addStorageIndicator(indicator) {
  const id = 'st-' + Date.now();
  adminState.storageIndicators.push({ id, ...indicator, createdAt: new Date() });
  return id;
}

export function getStorageIndicators() {
  return adminState.storageIndicators;
}

// Pending history drawer - fixed spacing/organization
export function addPendingHistory(item) {
  const itemWithTimestamp = {
    ...item,
    timestamp: new Date(),
    displayed: true
  };
  adminState.pendingHistory.push(itemWithTimestamp);
  return itemWithTimestamp;
}

export function getPendingHistory() {
  return adminState.pendingHistory;
}

// Remove from pending history (when action completed)
export function completePendingHistory(itemId) {
  adminState.pendingHistory = adminState.pendingHistory.filter(i => i.id !== itemId);
}

// Duplicate submit prevention
let submittedRequests = new Set();

export function isDuplicateRequest(requestId) {
  return submittedRequests.has(requestId);
}

export function markRequestSubmitted(requestId) {
  submittedRequests.add(requestId);
}

export function clearSubmittedRequest(requestId) {
  submittedRequests.delete(requestId);
}

// Validate form inputs
export function validateForm(formData, rules) {
  const errors = [];

  for (const [field, fieldRules] of Object.entries(rules)) {
    const value = formData[field];

    if (fieldRules.required && (!value || String(value).trim() === '')) {
      errors.push(`Campo ${field} é obrigatório`);
    }

    if (fieldRules.minLength && value && String(value).length < fieldRules.minLength) {
      errors.push(`Campo ${field} deve ter no mínimo ${fieldRules.minLength} caracteres`);
    }

    if (fieldRules.maxLength && value && String(value).length > fieldRules.maxLength) {
      errors.push(`Campo ${field} deve ter no máximo ${fieldRules.maxLength} caracteres`);
    }

    if (fieldRules.pattern && value && !fieldRules.pattern.test(value)) {
      errors.push(`Campo ${field} não corresponde ao formato esperado`);
    }
  }

  return errors;
}

// Responsiveness check
export function checkResponsiveness(document = globalThis.document) {
  const issues = [];

  // Check if meta viewport is present
  const viewport = document.querySelector('meta[name="viewport"]');
  if (!viewport) {
    issues.push('Meta viewport tag missing');
  }

  // Check for focusable elements
  const focusable = document.querySelectorAll('button, [href], input, select, textarea');
  if (focusable.length === 0) {
    issues.push('No focusable elements found');
  }

  return issues;
}
