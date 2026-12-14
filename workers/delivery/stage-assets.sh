#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mode="${1:-}"
if [[ "$mode" == "--preview" ]]; then
  [[ "${STOSKI_PREVIEW_SUPABASE_URL:-}" =~ ^https://[a-z0-9]+\.supabase\.co$ ]]
  [[ "$STOSKI_PREVIEW_SUPABASE_URL" != 'https://yncspxfsvlqdnodlsosb.supabase.co' ]]
  [[ "${STOSKI_PREVIEW_SUPABASE_PUBLISHABLE_KEY:-}" =~ ^sb_publishable_[a-zA-Z0-9_-]+$ ]]
  [[ "${STOSKI_PREVIEW_R2_ACCOUNT_ID:-}" =~ ^[0-9a-f]{32}$ ]]
elif [[ -n "$mode" ]]; then
  exit 2
fi
out="$(mktemp -d "${TMPDIR:-/tmp}/stoski-static.XXXXXXXX")"
cp -- index.html portfolio.html servicos.html contato.html admin.html robots.txt sitemap.xml site.webmanifest _headers .nojekyll "$out/"
# Only tracked, allowlisted static media and application files; never recursively copy local files.
while IFS= read -r -d '' path; do
  [[ -f "$path" && ! -L "$path" && "$path" != */.* ]] || continue
  case "$path" in
    assets/*.svg|assets/*.webp|assets/*.png|assets/*.jpg|assets/*.jpeg|assets/*.ico|assets/*.avif|assets/*.woff2|assets/*.mp4|assets/*.webm|css/*.css|js/admin.js|js/cms.js|js/main.js)
      install -D -m 0644 -- "$path" "$out/$path";;
  esac
done < <(git ls-files -z -- assets css js)
while IFS= read -r -d '' path; do
  [[ -f "$path" && ! -L "$path" ]] || continue
  case "$path" in
    *.html|*.css|*.js|*.mjs|*.svg|*.webp|*.png|*.jpg|*.jpeg|*.ico|*.avif|*.woff2)
      [[ "$path" != */.* && "$path" != */node_modules/* && "$path" != delivery/tests/* && "$path" != delivery/js/admin/test* && "$path" != delivery/js/admin/admin.js && "$path" != delivery/js/admin/gallery.js && "$path" != delivery/js/admin/links.js && "$path" != delivery/js/admin/pin.js && "$path" != delivery/js/public-site.js ]] || continue
      install -D -m 0644 -- "$path" "$out/$path"
      ;;
  esac
done < <(git ls-files -z -- delivery)
if [[ "$mode" == "--preview" ]]; then
  find "$out" -type f \( -name '*.html' -o -name '*.js' -o -name '*.mjs' -o -name '_headers' \) -exec \
    sed -i "s|https://yncspxfsvlqdnodlsosb.supabase.co|${STOSKI_PREVIEW_SUPABASE_URL}|g;s|sb_publishable_[a-zA-Z0-9_-]*|${STOSKI_PREVIEW_SUPABASE_PUBLISHABLE_KEY}|g" {} +
  if rg -q 'yncspxfsvlqdnodlsosb' "$out"; then exit 2; fi
  sed -i "s|connect-src 'self'|connect-src 'self' https://${STOSKI_PREVIEW_R2_ACCOUNT_ID}.r2.cloudflarestorage.com|" "$out/_headers"
fi
printf '%s\n' "$out"
