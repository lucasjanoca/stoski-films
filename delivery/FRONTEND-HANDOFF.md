# Entregas privadas — handoff do frontend

Branch: `feature/delivery-frontend` · Responsável pelo frontend: Claude · Backend/infra/segurança: Codex.

Este documento descreve **o que o frontend espera da API** `/api/delivery/v1`. O contrato acordado não foi alterado; o que falta está em [Alterações propostas](#alterações-propostas-no-contrato), e cada item está **desligado** por padrão até o backend confirmar.

---

## 1. Arquivos

| Caminho | Função |
|---|---|
| `delivery/index.html` | Central privada do cliente (sala de cinema) |
| `delivery/admin.html` | Módulo administrativo de entregas (separado do `/admin.html` atual) |
| `delivery/css/delivery-base.css` | Tokens, botões, campos, diálogos (mesma paleta do site) |
| `delivery/css/gallery.css` · `delivery/css/admin.css` | Estilos de cada área |
| `delivery/js/core/api.js` | Cliente HTTP do contrato (`{data}` / `{error:{code,message}}`) |
| `delivery/js/core/format.js` · `dom.js` | Formatação pt-BR e DOM seguro (sem `innerHTML` com dados) |
| `delivery/js/gallery.js` | Lógica do cliente |
| `delivery/js/admin/main.js` | Lógica do painel |
| `delivery/js/admin/auth.js` | Lê a sessão Supabase **existente** e envia `Authorization: Bearer <access_token>` |
| `delivery/js/admin/uploader.js` | Multipart retomável direto ao R2 (pausa, retomada, cancelamento, retry) |
| `delivery/js/admin/upload-rules.js` | Validação de tamanho/formato/cota (orientativa; o backend repete) |
| `delivery/js/admin/crc32-worker.js` | CRC32 em Web Worker (proposta para ZIP64; desligado) |
| `delivery/js/admin/config.js` | Chave **publicável** do Supabase, flags de rotas propostas, limites |
| `delivery/js/demo/mock-api.js` | Dados fictícios — só carrega com `?demo=` em `localhost`, `*.pages.dev`, `*.workers.dev` ou `preview.*` |
| `delivery/tests/run.mjs` | Testes Playwright do código real com a API interceptada |

Nenhum arquivo existente fora de `delivery/` foi modificado.

---

## 2. Área do cliente

### Fluxo
1. O link enviado ao cliente é `https://<domínio>/delivery/#t=<token>` (também aceita `?t=`). **O token fica no fragmento (`#`)** para não ir a logs, `Referer` nem cache.
2. O script lê o token, **remove-o da URL** (`history.replaceState`) antes de qualquer requisição e valida o formato `^[A-Za-z0-9_-]{16,256}$`. Formato inválido → tela "link não reconhecido", sem chamar a API.
3. `POST /access/exchange` `{ "token": "..." }` → o backend emite **cookie de sessão** e responde `{ data: { status: "active" | "pin_required" } }`.
4. Se `pin_required` → tela de PIN → `POST /access/verify-pin` `{ "pin": "<PIN digitado pelo cliente>" }`.
5. `GET /session` → `{ data: { status: "active" | "pin_required", expires_at? } }`. Sem token na URL, é a primeira chamada (sessão já existente).
6. `GET /gallery` → dados da sala.

O frontend **nunca** grava token em `localStorage`/`sessionStorage` (verificado em teste). Todas as chamadas usam `credentials: 'same-origin'`.

### Cookie esperado
`HttpOnly; Secure; SameSite=Strict; Path=/api/delivery/v1` (ou `/`), com validade ≤ validade do link. Página e API precisam estar **na mesma origem**: a página não declara outra origem em `connect-src` nem em `media-src`.

### `GET /gallery` — campos lidos
```jsonc
{
  "data": {
    "event": {
      "title": "Casamento na Fazenda Santa Clara",
      "client_name": "Marina & Rafael",          // "&" ou " e " recebe destaque tipográfico
      "event_date": "2026-10-17",                 // data sem hora = dia local
      "location": "Itu — SP",
      "message": "Texto de boas-vindas",          // opcional
      "cover": { "url": "/api/delivery/v1/..." }, // opcional; mesma origem (img-src 'self')
      "expires_at": "2027-02-25T23:59:59-03:00"   // ou event.access.expires_at
    },
    "films": [{
      "id": "f1", "title": "O filme", "subtitle": "…", "duration_seconds": 6130, "order": 0,
      "poster_url": "/api/delivery/v1/...",       // opcional; mesma origem
      "web":      { "file_id": "w1", "size_bytes": 6871947673, "mime_type": "video/mp4", "available": true } | null,
      "original": { "file_id": "o1", "size_bytes": 50251117363, "filename": "Filme.mov", "mime_type": "video/quicktime", "available": true } | null
    }],
    "archive": { "enabled": true, "size_bytes": 87194767360, "file_count": 4 },
    "contact": { "whatsapp_url": "https://wa.me/55..." } // opcional; só wa.me/api.whatsapp.com são aceitos
  }
}
```
**Alternativa aceita:** em vez de `films`, uma lista plana `files: [{ id, kind: "original"|"web", film_id|title, size_bytes, filename, duration_seconds, poster_url, status }]`. O frontend agrupa por `film_id` (ou `title`).

### Mídia (sem fetch, direto no navegador)
- Player: `<video src="/api/delivery/v1/files/{web.file_id}/play">`. Exige **Range/206**, `Content-Type: video/mp4` e MP4 com *faststart* (moov no início). O iOS Safari não toca sem Range correto.
- Download: `<a href="/api/delivery/v1/files/{original.file_id}/download" download>`. Exige `Content-Disposition: attachment; filename*=UTF-8''...`, `Content-Length` e `Accept-Ranges: bytes` para o navegador retomar o download.
- ZIP: `<a href="/api/delivery/v1/archive">`, exibido **somente** se `archive.enabled === true`.
- Se o `<video>` falhar, o frontend chama `GET /session` para distinguir sessão expirada/revogada de falha de rede.

### Estados e códigos de erro tratados
| `error.code` | Tela |
|---|---|
| `link_expired`, `event_expired`, `access_expired`, `gone` (410) | Acesso expirado |
| `link_revoked`, `access_revoked` | Link desativado |
| `session_expired` | Sessão encerrada — abrir o link novamente |
| `invalid_token`, `link_not_found`, `not_found` | Link não reconhecido |
| `unauthorized`, `forbidden`, `session_missing`, `pin_required` (em `/gallery`) | Sala reservada |
| `rate_limited` (429) | Muitas tentativas |
| `pin_invalid` (+ `details.attempts_remaining`, opcional) | Erro no PIN, com tentativas restantes |
| `pin_locked` | PIN bloqueado |
| rede/timeout | Sem conexão + "Tentar novamente" |
| qualquer outro / 5xx sem JSON | Instabilidade + "Tentar novamente" |

A sala também se fecha sozinha quando `expires_at` passa com a página aberta.

---

## 3. Painel de entregas

### Autenticação
`delivery/admin.html` carrega o mesmo `supabase-js@2.120.0` (mesmo SRI do site), cria um cliente com a mesma URL e chave **publicável** e lê a sessão persistida pelo `/admin.html` (mesma origem). Não há login novo. Cada chamada envia `Authorization: Bearer <access_token>`. Em `401`, o frontend tenta `refreshSession()` uma vez e repete a chamada.

**O Worker deve:** validar o JWT (JWKS do Supabase), exigir usuário ativo em `stoski_admins` **com permissão de entregas** (de preferência um papel ou flag separado de editor de conteúdo) e, se adotado, `aal2` (MFA).

Portão de acesso, feito com `GET /admin/storage`:

| Resposta | Tela |
|---|---|
| sem sessão Supabase | "Entre pelo painel" (nenhuma chamada à API) |
| `401` (após refresh) | Sessão expirada |
| `403` | Acesso não autorizado |
| `404` ou resposta sem `{data}` | "Módulo de entregas ainda não conectado" |

### Campos esperados
**Evento** (`GET/POST /admin/events`, `PATCH /admin/events/:id`):
```jsonc
{ "id": "ev1", "title": "…", "client_name": "…", "client_email": "…|null", "client_phone": "…|null",
  "event_date": "YYYY-MM-DD|null", "location": "…|null", "message": "…|null",
  "status": "active|draft|expired", "expires_at": "ISO-8601", "created_at": "ISO-8601",
  "file_count": 3, "total_bytes": 123, "active_links": 1 }   // os três últimos alimentam a visão geral
```
- O `POST` envia todos os campos editáveis. `expires_at` vai como fim do dia em São Paulo (`T23:59:59-03:00` → ISO UTC).
- O `PATCH` envia **apenas os campos alterados**; a prorrogação envia só `{ "expires_at": "…" }`.
- `GET /admin/events` pode retornar o array direto ou `{ events: [...] }`.

**Arquivo** (`GET /admin/events/:id/files`):
`{ id, film_id, title, kind: "original"|"web", filename, size_bytes, mime_type, status: "uploading"|"processing"|"ready"|"failed"|"deleted", duration_seconds?, created_at }`

**Link** — `POST /admin/events/:id/links`. O corpo enviado é `{ label|null, expires_at, require_pin, pin? }`. Sem `pin`, o servidor gera um.
Resposta esperada: `{ id, url, pin?, label, expires_at, require_pin, created_at }`.
- `url` deve ser **absoluta**. Fallback: se vier só `token`, o frontend monta `origin + /delivery/#t=<token>`.
- `url` e `pin` são exibidos **uma única vez** e apagados do DOM quando o diálogo fecha; nunca são persistidos.
- O botão do WhatsApp envia somente o link; o PIN deve seguir em outra mensagem.

`POST /admin/links/:id/revoke` → `{ id, revoked_at }`.

**Armazenamento** (`GET /admin/storage`):
`{ quota_bytes, used_bytes, reserved_bytes }`. Alertas aparecem em 80% e 95%, e o upload é bloqueado localmente se o tamanho exceder o espaço livre.

**Exclusões:** `DELETE /admin/events/:id` (o usuário precisa digitar EXCLUIR) e `DELETE /admin/files/:id` (confirmação simples). Ambos aceitam `{data:{...}}` ou `204`.

**Erros de validação:** se o backend enviar `error.details.fields = { campo: "mensagem" }`, as mensagens aparecem junto ao campo correspondente.

### Upload multipart (bytes nunca passam pelo Worker)
1. `POST /admin/uploads/init` →
   corpo: `{ event_id, filename, size_bytes, content_type, kind, title, film_id?, last_modified? }`
   resposta: `{ upload_id, part_size_bytes (≥ 5 MiB), part_count }`
   - O backend escolhe `part_size_bytes`. Sugestão: `max(64 MiB, ceil(size/9000))`, para caber nas 10.000 partes.
2. `POST /admin/uploads/:id/parts` → corpo `{ part_numbers: [n…] }` (lotes de até 16) → `{ parts: [{ part_number, url }] }`.
3. `PUT <url>` com o pedaço do arquivo via XHR, para ter progresso. **A configuração CORS do R2 precisa:**
   - `AllowedOrigins: [<origem do painel>]`
   - `AllowedMethods: [PUT]`
   - `AllowedHeaders: [*]`
   - `ExposeHeaders: [ETag]`
   - `MaxAgeSeconds: 3600`

   Sem `ExposeHeaders: ETag`, o upload para com a mensagem "configuração CORS do R2".
4. `POST /admin/uploads/:id/complete` → corpo `{ parts: [{ part_number, etag }] }`, em ordem crescente → resposta: o objeto **Arquivo** criado.
5. `POST /admin/uploads/:id/abort` ao cancelar (com confirmação).
6. Retomada após recarregar a página ou fechar o navegador: `GET /admin/uploads/:id` → `{ status: "in_progress"|"completed"|"aborted", part_size_bytes, uploaded_parts: [{ part_number, etag, size_bytes }] }`. **Nota:** o contrato cita "consultar progresso"; o frontend depende de `uploaded_parts` com `etag` (equivale a `ListParts` do R2).

Comportamento do cliente:
- 4 partes em paralelo; até 5 tentativas com espera exponencial em rede/5xx.
- 403 na URL pré-assinada: pede uma URL nova uma vez.
- Pausa automática quando o navegador fica offline e retomada quando volta.
- `wakeLock` durante o envio e aviso `beforeunload` se houver envio ativo.
- Para retomar, guarda **só metadados** em `localStorage['stoski_delivery_uploads_v1']`: `uploadId`, `eventId`, `kind`, `title`, nome, tamanho, impressão (nome+tamanho+data de modificação), `partSize`, `createdAt`. URLs pré-assinadas e ETags ficam só em memória. Registros com mais de 7 dias são descartados.
- O backend deve manter uma regra de ciclo de vida no R2 que aborte multipart incompleto (sugestão: 7 dias, alinhado ao TTL local).

Limites validados no navegador (o backend deve repetir):
- até **50 GiB** por arquivo;
- original: `.mp4 .mov .m4v .mxf .mkv`;
- versão web: `.mp4 .m4v`, com aviso acima de 15 GiB;
- espaço livre suficiente.

Para pareamento original ↔ versão web, a fila de upload permite escolher um filme existente e envia o `film_id` dele.

---

## 4. Alterações propostas no contrato

Nenhuma foi implementada como obrigatória; todas estão atrás de flags em `delivery/js/admin/config.js`.

| # | Proposta | Motivo | Flag/fallback atual |
|---|---|---|---|
| 1 | `GET /admin/events/:id/links` → `[{ id, label, expires_at, require_pin, created_at, last_access_at, revoked_at }]` | Gerenciar e revogar links antigos; hoje só é possível ver os criados na sessão atual | `FEATURES.eventLinksList=false`; mostra links da sessão e o contador `active_links` |
| 2 | `GET /admin/activity?event_id=&limit=` → `[{ id, at, type, event_id, detail, actor }]` | Histórico de atividades exigido no escopo. Tipos já mapeados: `event.created/updated/extended/deleted/expired`, `file.uploaded/deleted/played/downloaded`, `archive.downloaded`, `link.created/revoked`, `access.granted/denied`, `pin.failed/locked` | `FEATURES.activityLog=false`; exibe aviso neutro |
| 3 | `checksum_crc32` (hex, 8 caracteres) opcional em `POST /admin/uploads/:id/complete` | Permite ZIP64 determinístico (tamanho exato + Range) sem recalcular CRC no Worker | `FEATURES.sendCrc32=false` (worker pronto e testado) |
| 4 | `error.details.attempts_remaining` em `pin_invalid` | Mostrar tentativas restantes | Opcional; sem ele, mensagem genérica |
| 5 | `error.details.fields` em erros de validação | Erro junto ao campo | Opcional; sem ele, mensagem geral |
| 6 | `GET /admin/uploads/:id` incluir `uploaded_parts[].etag` | Retomada sem reenviar partes concluídas | Necessário para a retomada |
| 7 | Rota para **capa e pôsteres** (ex.: `GET /files/:id/poster` ou `cover.url` assinada na mesma origem) e campo de capa no `POST/PATCH /admin/events` | Capa cinematográfica e miniaturas. O contrato não define de onde vêm as imagens | Sem imagem: degradê da marca |
| 8 | `PATCH /admin/files/:id` `{ title, film_id, order }` | Renomear e reordenar filmes e corrigir pareamento | Não exposto na UI |
| 9 | `POST /admin/events/:id/links` retornar `url` absoluta | Evita o frontend deduzir domínio e caminho | Fallback com `token` |

---

## 5. Requisitos de segurança que dependem do backend

- **Autorização por objeto:** `/files/:id/*` deve conferir se o arquivo pertence ao evento da sessão. IDs vindos do cliente nunca são chaves do R2.
- **CSRF:** cookies `SameSite=Strict` e rejeição de `POST` sem `Content-Type: application/json` ou com `Origin` diferente. O frontend sempre envia JSON.
- **Cache:** `Cache-Control: no-store` nas respostas JSON; mídia `private`.
- **Headers HTTP na hospedagem Cloudflare:** `frame-ancestors 'none'`, HSTS e `X-Content-Type-Options`. As páginas já trazem CSP por meta tag, mas `frame-ancestors` só funciona como header.
- **Revogação:** deve valer imediatamente em `/play`, `/download` e `/archive`, inclusive para downloads em andamento (o frontend não armazena nada que contorne isso).
- **Limite de taxa** em `/access/exchange` e `/access/verify-pin` (o frontend trata `429` e `pin_locked`).

---

## 6. Como testar

```bash
# servidor estático simples na raiz do repositório
python3 -m http.server 8080
# Cliente (demonstração): http://localhost:8080/delivery/?demo=ok
#   estados: ok · pin (PIN 2468) · expiring · noarchive · empty · expired · revoked · invalid · unauthorized · network · error · loading
# Painel (demonstração):  http://localhost:8080/delivery/admin.html?demo=1   (critical · empty · forbidden · offline-api · slow)

# Testes automatizados (Chromium do Playwright)
SUPABASE_UMD=/caminho/supabase-js-2.120.0/dist/umd/supabase.js node delivery/tests/run.mjs
# (obtido com: npm pack @supabase/supabase-js@2.120.0; sem a variável, os testes do painel são pulados)
```

O modo demonstração é recusado em qualquer outro domínio (testado), exibe faixa permanente "dados fictícios" e não baixa nem reproduz arquivos.

---

## 7. Possíveis conflitos

- **Dois clientes supabase-js na mesma origem:** o `/admin.html` e o `/delivery/admin.html` abertos em abas diferentes renovam o mesmo token. O Supabase tolera a reutilização do refresh token por cerca de 10 s. Se surgirem logouts, desligar `autoRefreshToken` no módulo de entregas e depender do `refresh()` sob demanda.
- **Deploy pelo GitHub Pages:** a workflow publica o repositório inteiro, então `delivery/` (incluindo `tests/` e `demo/`) iria junto ao mesclar na `main`. Recomendo excluir `delivery/tests` e `delivery/js/demo` do pacote de produção (`.assetsignore` no Cloudflare ou etapa de build).
- **Rotas `/api/delivery/v1/*`** precisam ser atendidas pelo Worker **na mesma origem** do site. No GitHub Pages isso não funciona; a integração depende da migração para hospedagem Cloudflare.
- **CSP do painel** permite `connect-src https://*.r2.cloudflarestorage.com`. Se o backend usar domínio próprio nas URLs pré-assinadas, ajustar.
- **Google Fonts** é carregado como no site atual. Para privacidade máxima na sala do cliente, hospedar as fontes localmente.
