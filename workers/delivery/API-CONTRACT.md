# API de entrega privada

Base relativa `/api/delivery/v1`. Use a mesma origem HTTPS para o site e a API. Os exemplos e os campos descrevem o código desta branch. O ambiente hospedado depende da ativação descrita em [OPERATION.md](OPERATION.md).

Use `Content-Type: application/json` em requisições com corpo. Sucesso JSON tem a forma `{"data": ...}`. Erros têm a forma `{"error":{"code":"...","message":"..."}}`. Use `code` para decidir qual mensagem exibir. IDs são UUIDs e datas usam ISO 8601 UTC. Tamanho e cotas são em bytes. Respostas privadas usam `Cache-Control: private, no-store`.

## Cliente

Use `credentials: "same-origin"`. Entregue links com o token no fragmento da URL, por exemplo `/delivery/#<token>`, remova o fragmento com `history.replaceState` e faça a troca via POST. O navegador gerencia o cookie `__Host-stoski_delivery` com Secure, HttpOnly e SameSite=Strict. POST de troca e PIN exigem um cabeçalho Origin igual ao da API. A sessão pendente dura 10 minutos e a verificada até 8 horas, limitada pela validade do link e do evento. Uma nova troca substitui o cookie corrente na mesma origem.

| Método e rota | Entrada | Resposta `data` |
| --- | --- | --- |
| POST `/access/exchange` | `{token}` com 64 dígitos hexadecimais | `{pinRequired}` e cookie |
| POST `/access/verify-pin` | Cookie pendente e `{pin}` com 6 a 12 dígitos | `{pinRequired:false}` e cookie atualizado |
| GET `/session` | Cookie | `{pinRequired:true}` ou `{pinRequired:false,eventId}` |
| GET `/gallery` | Cookie verificado | `{event:{id,title,expiresAt},films:[{id,title}],files:[File]}` |
| GET `/files/:id/play` | Cookie verificado e Range opcional | Corpo binário da versão web, `200` ou `206` |
| GET `/files/:id/download` | Cookie verificado e Range opcional | Corpo binário com `Content-Disposition: attachment`, `200` ou `206` |
| GET `/archive` | Cookie verificado | ZIP64 STORE por fluxo de originais, sem Range. Máximo de 20 arquivos e 1 MiB de dados no total |

`File` tem `{id,filmId,kind,name,mime,bytes}`. `kind` é `web` ou `original`. Para Range de intervalo único, envie `Range: bytes=0-1048575`. A resposta inclui `Accept-Ranges: bytes`, `Content-Length` e, para `206`, `Content-Range`. Intervalo inválido ou múltiplo retorna `416` sem corpo com `Content-Range: bytes */<tamanho>`. Cada nova requisição verifica a sessão, o link, a validade do evento e a associação do arquivo ao evento. Revogação afeta novas requisições. Um stream já autorizado pode terminar e o arquivo baixado pode ser copiado.

Exemplo de troca e reprodução.

```js
const response = await fetch('/api/delivery/v1/access/exchange', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token }),
});
const result = await response.json();
// Após confirmar o PIN, se solicitado, a origem do vídeo usa o cookie automaticamente.
video.src = '/api/delivery/v1/files/' + encodeURIComponent(fileId) + '/play';
```

## Administração

Envie `Authorization: Bearer <access_token Supabase>` em cada requisição. O servidor exige sessão Supabase ativa, usuário confirmado, papel ativo na tabela do CMS e MFA em AAL2 com fator verificado. Editores podem criar eventos, gerenciar links e uploads. Proprietários também podem alterar a validade de eventos e agendar a exclusão de eventos e arquivos. Use um token atualizado após confirmar o TOTP.

| Método e rota | Entrada | Resposta `data` |
| --- | --- | --- |
| GET `/admin/events` | Nenhuma | Até 100 eventos ordenados por expiração |
| POST `/admin/events` | `{title,clientName,clientEmail?}` | Evento com expiração inicial em 90 dias |
| PATCH `/admin/events/:id` | `{title?,expiresAt?}`, ao menos um campo, proprietário | Evento atualizado |
| DELETE `/admin/events/:id` | Proprietário | Evento com `deleting:true`; acesso encerrado e limpeza agendada |
| GET `/admin/events/:id/files` | ID de evento | Até 500 itens `{...File,state,title}` |
| GET `/admin/events/:id/links` | ID de evento | Metadados `{id,expires_at,revoked_at,require_pin}`; nunca inclui hashes ou tokens |
| GET `/admin/activity` | `?event_id=<UUID>&limit=100` opcional | Até 200 registros de auditoria `{id,event_id,type,at}` |
| POST `/admin/events/:id/links` | `{expiresAt?,pin?}`, expiração até a do evento | `{id,token,expiresAt}`, token disponível nesta resposta |
| POST `/admin/links/:id/revoke` | Sem corpo | `{revoked:true}` |
| POST `/admin/uploads/init` | `{eventId,filmId?,title?,kind,name,mime,bytes}`; informe `title` para novo filme | `{...File,partSize,expiresAt,state}`; use `id` como ID do upload |
| POST `/admin/uploads/:id/parts` | `{partNumber,md5}` | `{url,headers:{"Content-MD5":"..."},expiresIn:300}` |
| GET `/admin/uploads/:id` | `?after=0` para listar partes no R2; siga `nextAfter` | `{...File,partSize,expiresAt,state,parts?,nextAfter?}` |
| POST `/admin/uploads/:id/complete` | `{parts:[{partNumber,etag}]}`, ordenado e contíguo | `File` publicado |
| POST `/admin/uploads/:id/abort` | Sem corpo, upload ativo ou em limpeza | `{aborted:true}` |
| DELETE `/admin/files/:id` | Proprietário, arquivo pronto | `{scheduled:true}` |
| GET `/admin/storage` | Nenhuma | `{limitBytes,committedBytes,reservedBytes}` |

Eventos administrativos usam `id,title,client_id,expires_at,deleting,warned_at`; a listagem também inclui `client_name,client_email`. A criação usa validade inicial de 90 dias. Edição de título e validade é reservada ao proprietário. Campos extras sem persistência (telefone, local, mensagem, data do evento e rótulo de link) ficam indisponíveis no ambiente real. Estados de arquivo são `reserved`, `uploading`, `completing`, `ready` e `deleting`. Nomes e títulos têm até 200 caracteres. MIME aceita `video/mp4`, `video/webm`, `video/quicktime` e `application/octet-stream`. A versão web aceita MP4 e WebM. A API recebe as versões já codificadas.

### Multipart

1. Reserve cota e salve o ID da resposta de `init`. Divida o arquivo em partes de 16 MiB, numeradas a partir de 1, com a última parte podendo ser menor.
2. Calcule o MD5 binário de cada parte e codifique em Base64. Solicite URL para a parte. Use o cabeçalho `Content-MD5` retornado e envie a fatia diretamente ao R2 com PUT. O navegador gera o Content-Length da fatia, que deve corresponder ao tamanho assinado. Use `credentials: "omit"` no PUT. A API recebe apenas metadados.
3. Guarde `ETag` de cada resposta. Após uma interrupção, consulte `GET .../:id?after=0` e pagine com `nextAfter` para encontrar partes no R2. Confirme a identidade do arquivo local e reenvie as partes ausentes. Emita outra URL se a anterior expirar.
4. Envie todos os pares `{partNumber,etag}` ordenados para `complete`. A API compara o tamanho persistido com a reserva antes de disponibilizar o arquivo. O R2 aplica checksum por parte. Para cancelamento antes da finalização, use `abort`.
5. A reserva vence em 24 horas. Links de partes vencem em cinco minutos. O limite inicial por arquivo é 50.000.000.000 bytes e a capacidade planejada é 1.000.000.000.000 bytes. A cota começa em zero até definição explícita de orçamento de ambiente.

### Erros

| HTTP | Códigos e comportamento |
| --- | --- |
| 400 | `INVALID_REQUEST`, `INVALID_JSON` |
| 401 | `LINK_INVALID`, `SESSION_REQUIRED`, `SESSION_INVALID`, `ADMIN_AUTH_REQUIRED` |
| 403 | `PIN_REQUIRED`, `PIN_INVALID_OR_LOCKED`, `ORIGIN_DENIED`, `OWNER_REQUIRED`, `ADMIN_MFA_OR_ROLE_REQUIRED` |
| 404 | `NOT_FOUND`; IDs fora do evento retornam o mesmo resultado dos inexistentes |
| 409 | `CONFLICT`, `PIN_ALREADY_VERIFIED`, `EVENT_CHANGED`, `EVENT_CLOSED`, `UPLOAD_STATE`, `PARTS_NOT_COMPLETE` |
| 413 | `QUOTA_EXCEEDED`, `REQUEST_TOO_LARGE` |
| 416 | Range inválido, resposta vazia com Content-Range |
| 422 | `SIZE_MISMATCH` |
| 429 | `RATE_LIMITED` |
| 413 | `ARCHIVE_TOO_LARGE` acima do limite do ZIP. Use download individual |
| 503 | `DATABASE_UNAVAILABLE`, `SERVICE_UNAVAILABLE` |

Cinco erros de PIN bloqueiam o link. Revogue e gere um novo quando autorizado. O controle por IP limita troca e verificação a 40 tentativas por minuto. O binding opcional de rate limit permite limitar também os demais endpoints na borda.
