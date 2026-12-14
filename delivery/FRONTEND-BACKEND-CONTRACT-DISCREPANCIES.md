# Frontend-Backend Contract Discrepancies

## Overview
This document identifies discrepancies between the Cloudflare Worker backend (`workers/delivery/index.mjs`) and the frontend admin panel (`delivery/js/admin/main.js`) that need resolution for successful integration.

---

## 1. POST /admin/uploads/init

### Backend Expectations (index.mjs:228-232)
```js
const file = await db(rpc('reserve'), {}, 'POST', {
  event: id(data.eventId),           // expects: eventId (UUID)
  film: data.filmId ? id(data.filmId) : null,  // expects: filmId (UUID) or null
  label: data.filmId ? '' : label(data.title), // expects: title when no filmId
  file_kind: data.kind,              // expects: 'original' or 'web'
  file_name: label(data.name),       // expects: name (filename)
  file_mime: data.mime,              // expects: MIME type
  file_bytes: data.bytes,            // expects: byte count (SafeInteger > 0, <= 50000000000)
});
```

### Frontend Sends (main.js:155-164)
```js
const init = await this.api.post('/admin/uploads/init', {
  event_id: this.eventId,            // frontend field name: event_id
  filename: this.file.name,          // frontend field name: filename
  size_bytes: this.file.size,        // frontend field name: size_bytes
  content_type: contentTypeFor(this.file), // frontend field name: content_type
  kind: this.kind,                   // matches: kind
  title: this.title,                 // matches: title
  film_id: this.filmId || undefined, // frontend field name: film_id
  last_modified: this.file.lastModified || undefined // extra field not expected by backend
});
```

### Discrepancies

| Backend Field | Frontend Field | Mismatch | Impact |
|---|---|---|---|
| `event` (UUID) | `event_id` | Name difference | Should work if API maps by position, but explicit mapping needed |
| `film` (UUID|null) | `film_id` | Name difference | Same as above |
| `label` (title) | `title` | Match | ✓ |
| `file_kind` (`kind`) | `kind` | Match | ✓ |
| `file_name` (`name`) | `filename` | Name difference | Backend uses `label(data.name)` - frontend sends `filename` |
| `file_mime` (`mime`) | `content_type` | Name difference | Backend uses `data.mime` - frontend sends `content_type` |
| `file_bytes` (`bytes`) | `size_bytes` | Name difference | Backend uses `data.bytes` - frontend sends `size_bytes` |
| — | `last_modified` | Extra field | Frontend sends, backend ignores (no mapping) |

### Resolution
Frontend needs to map its field names to match backend expectations, OR backend needs to accept frontend field names. The cleanest approach is to update the frontend to send backend-compatible names.

---

## 2. POST /admin/events/:id/links

### Backend Expectations (index.mjs:343-354)
```js
if (action === 'links' && method === 'POST') {
  const data = await body(request);
  const expires = data.expiresAt ? date(data.expiresAt) : event.expires_at;
  requireValue(live(expires) && Date.parse(expires) <= Date.parse(event.expires_at));
  requireValue(data.pin === undefined || typeof data.pin === 'string' && /^\d{6,12}$/.test(data.pin));
  const link = crypto.randomUUID();
  const secret = random();
  await db(table('links'), {}, 'POST', { id: link, event_id: target, expires_at: expires,
    token_hash: await digest(secret), pin_hash: data.pin ? hex(await hmac(env.PIN_PEPPER, link + ':' + data.pin)) : null });
  return ok({ id: link, token: secret, expiresAt: expires });
}
```

**Backend input**: `{expiresAt?, pin?}`
- `expiresAt`: ISO 8601 UTC date string (optional, defaults to event expiry)
- `pin`: 6-12 digit string (optional; if provided, `pin_hash` is stored in link)

**Backend output**: `{id: link, token: secret, expiresAt: expires}`

### Frontend Sends (main.js:880)
```js
const body = { label: form.label.value.trim() || null, expires_at: expires, require_pin: form.require_pin.checked };
if (form.require_pin.checked && pin) body.pin = pin;
```

**Frontend input**: `{label, expires_at, require_pin, pin}`
- `label`: link label (optional)
- `expires_at`: date string in `YYYY-MM-DD` format (from `endOfDayIso()`)
- `require_pin`: boolean from checkbox
- `pin`: 4-8 digit PIN (from form input, validated as `^\d{4,8}$`)

**Frontend URL construction** (main.js:886):
```js
const url = link.url || (link.token ? location.origin + '/delivery/#t=' + encodeURIComponent(link.token) : '');
```

### Discrepancies

| Backend Field | Frontend Field | Mismatch | Impact |
|---|---|---|---|
| `expiresAt` (ISO UTC) | `expires_at` (YYYY-MM-DD) | Format difference | Backend expects ISO 8601 UTC; frontend sends YYYY-MM-DD which gets converted via `date()` function |
| `pin` (6-12 digits) | `pin` (4-8 digits) | Range mismatch | Backend expects `^\d{6,12}$`; frontend validates as `^\d{4,8}$` — PIN range differs |
| — | `require_pin` | Extra field | Frontend sends, backend doesn't use this flag directly; PIN is optional and detected by presence |
| — | `label` | Extra field | Frontend sends, backend doesn't store label (only generates UUID) |

### Resolution
1. Frontend `expires_at` needs to be converted to ISO 8601 UTC format before sending, or backend needs to accept YYYY-MM-DD
2. PIN length validation needs alignment: backend `6-12` vs frontend `4-8`

---

## 3. Date Bug in format.js

### The Bug
`format.js:parseDate` adds `T12:00:00-03:00` to YYYY-MM-DD dates to prevent "going back a day":

```js
export function parseDate(value) {
  if (!value) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T12:00:00-03:00') : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
```

**Why it exists**: When a date like `2026-10-17` is parsed as `new Date('2026-10-17')`, JavaScript treats it in local timezone (UTC-3 in Brazil), which can cause the date to "go back" to `16/10` when converted. Adding `T12:00:00-03:00` fixes this by explicitly setting the time to midday in São Paulo timezone.

### Verification Test
```js
// Ensure formatDate('2026-10-17') displays as "17/10" not "16/10"
import { formatDate, parseDate } from './format.js';

// Test case
const parsed = parseDate('2026-10-17');
console.log('Parsed date:', parsed);  // Should be 2026-10-17 in São Paulo timezone
console.log('Formatted:', formatDate('2026-10-17'));  // Should output "17/10"

const parsed2 = parseDate('2026-10-16');
console.log('Parsed date 2:', parsed2);  // Should be 2026-10-16
console.log('Formatted 2:', formatDate('2026-10-16'));  // Should output "16/10"
```

### Expected Output
- `formatDate('2026-10-17')` → `"17/10"` (not "16/10")
- `formatDate('2026-10-16')` → `"16/10"`

The `T12:00:00-03:00` suffix is critical — without it, `new Date('2026-10-17')` in UTC-3 would be `2026-10-16T21:00:00Z`, and converting back could show "16/10".

---

## 4. Additional Observations

### Feature Flags (config.js)
```js
export const FEATURES = {
  eventLinksList: false,   // GET /admin/events/:id/links
  activityLog: false,      // GET /admin/activity?event_id=
  sendCrc32: false         // checksum_crc32 field in POST /admin/uploads/:id/complete
};
```

These flags gate frontend features but the backend always supports the endpoints. When features are enabled, frontend must ensure contract compliance.

### Upload Flow Verification
- **Backend partNumber**: 1-based integer (index.mjs:265): `requireValue(Number.isInteger(data.partNumber) && data.partNumber >= 1 && data.partNumber <= count)`
- **Backend md5**: Base64 `^[A-Za-z0-9+/]{21}[AQgw]==$/` (index.mjs:266)
- **Frontend uploader.js**: Sends `{partNumber, md5}` via `api.post('/admin/uploads/:id/parts', { part_numbers: wanted })` — see uploader.js:225

The upload part request uses `part_numbers` array rather than single `partNumber/md5` per request, but individual part URLs are fetched one at a time.

---

## 5. Summary of Required Fixes

### High Priority
1. **Upload init field mapping**: Fix frontend→backend field name mismatches (`filename`→`name`, `size_bytes`→`bytes`, `content_type`→`mime`)
2. **PIN length alignment**: Either extend frontend validation to `6-12` or adjust backend to accept `4-8`
3. **Link expiresAt format**: Convert frontend `expires_at` (YYYY-MM-DD) to ISO 8601 UTC before sending, or update backend acceptance

### Medium Priority
4. **Date bug confirmation**: Verify `formatDate('2026-10-17')` → `"17/10"` with the `T12:00:00-03:00` fix
5. **Feature flag/backend parity**: Ensure when FEATURES are enabled, backend contracts are fully compatible

### Low Priority
6. **Upload part request format**: Confirm whether `part_numbers` array or individual `partNumber/md5` is the canonical format
7. **Label field in links**: Determine if frontend `label` should be stored or if backend-generated UUID suffices