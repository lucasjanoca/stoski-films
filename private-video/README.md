# Entregas privadas — Stoski Films

Os controles ficam na aba **Entregas privadas do admin.html existente**, sem outro painel. O cliente usa `/private-video/?event=UUID`. O Worker deve atender somente `stoski-films.infotech-io.com.br/private-video/*`; as páginas públicas seguem no GitHub Pages. A rota ainda não foi configurada.

## Estado em 6 de dezembro de 2026

- Duas migrações aplicadas no Supabase: 13 tabelas privadas com RLS habilitado/forçado, sem acesso de anon/authenticated; RPC exclusiva do backend.
- Dois administradores privados existentes; nenhum MFA verificado. Cada um precisa cadastrar seu próprio TOTP.
- Worker compilado, **não publicado**, `PRIVATE_VIDEO_ENABLED=false`.
- R2 desativado: HTTP 403, código 10042. Nenhum bucket, contratação ou recurso pago foi criado. Não há dados reais de clientes neste módulo.
- Auth/Turnstile reais, CORS/assinaturas R2 remotas e operação sob carga continuam pendentes. Não liberar para produção com base apenas nos testes locais.

## Controles de segurança

Senha exclusiva por evento (mínimo 20 caracteres, gerador de 24 bytes aleatórios), PBKDF2-SHA256 com salt e comparação constante. Sessão aleatória de 256 bits, somente hash no banco, cookie __Host- Secure/HttpOnly/SameSite=Strict, até 12h. Evento, versão, sessão, validade e vínculo do arquivo são conferidos no servidor. Troca de senha, revogação ou logout bloqueiam próximas requisições.

Admin usa Supabase Auth no backend e TOTP. JWT fica em cookie HttpOnly; refresh token não é persistido nem entregue ao navegador. Cada operação exige AAL2, sessão viva, usuário ativo e presença nas listas CMS e stoski_video.admins. O CMS antigo não pode conceder acesso privado sozinho. Após expirar, a sessão privada exige novo login.

Origin exato nas mutações. Turnstile valida hostname, ação e uso único; indisponibilidade nega acesso. Limites atômicos: 240 req/min/IP; 8 logins cliente/min/IP; 20 tentativas/min/evento; 5 logins admin/min/IP; 8 operações MFA/min/IP; 2 emissões ZIP/min/IP. Orçamento adicional de 2 TB/dia/evento para concessões de download individual/ZIP: não mede tráfego efetivo nem constitui teto financeiro; reprodução/reuso de links também geram operações.

No-store, no-referrer, CSP, HSTS, nosniff e anti-frame. Novos dados da interface usam textContent. Credenciais R2 e chave privilegiada Supabase ficam somente no Worker. Logs não incluem URL/cookie/senha/corpo; tracing desabilitado. Pacote público tem lista explícita e exclui backend/SQL/testes/dependências.

## Uploads e armazenamento

- **40 GB decimais por arquivo**, MP4/MOV/WebM; validação de extensão/MIME. Não há decodificação, transcodificação, antivírus ou garantia de codec.
- Multipart direto navegador → S3/R2, partes de 32 MiB. Worker só autoriza/assina. PUT de 5 minutos vincula objeto/upload/parte, **Content-Length e Content-MD5 assinados**.
- MD5 de cada parte fixado na primeira assinatura impede alteração silenciosa na retomada. R2 valida Content-MD5 e ETags na conclusão; backend confere tamanho final. ETag tratado como identificador opaco.
- **1 TB decimal** reservado sob trava atômica. Pendências/interrupções/exclusões não confirmadas continuam ocupando quota. Não permitir outros gravadores no bucket.
- Seleção múltipla, progresso, velocidade/estimativa, três tentativas por parte, pausa, cancelamento e retomada no mesmo navegador com o mesmo arquivo. LocalStorage guarda apenas referência/ID/fingerprint. Reserva de 24h.
- CORS deve permitir somente origem do painel, PUT, Content-MD5/Content-Type e expor ETag. Exemplo S3 em r2-cors.s3.json. Isso não autoriza leitura pública.

## Downloads e ZIP64

Links de mídia: tokens aleatórios de 5 minutos vinculados à sessão, sem expor leitura pública R2. GET/HEAD/Range revalidam acesso; original permanece intacto. Player renova o link durante reprodução e orienta download para formato incompatível.

ZIP64 por zip.js, STORE, streaming com backpressure e uma entrada por vez; nenhum ZIP permanente ou arquivo completo em memória. UUID prefixa nomes para evitar colisão/traversal. Autorização antes e entre arquivos; continuidade depende da sessão/evento após iniciar. Falha/cancelamento aborta o fluxo, sem temporários. Interrupção exige novo ZIP, sem Range; até 2.000 arquivos. CPU/memória/duração de ZIP grande ainda precisam ser medidos remotamente.

Transferência já iniciada pode terminar após revogação; bytes recebidos não podem ser recolhidos. Não há DRM que impeça compartilhamento pelo cliente.

## Retenção e exclusão

Eventos começam em preparação e sem acesso. **Liberar ao cliente**, com ao menos um arquivo pronto, inicia 90 dias. Renovação antes do vencimento define mais 90 dias a partir da renovação. Expiração bloqueia imediatamente, independentemente da remoção física.

Cron de 15 minutos, lotes de dez: marca inacessível, aborta multipart/exclui R2 e só então libera quota. Repetição idempotente; falhas ficam pendentes, auditadas e repetidas. Exclusão manual tem confirmação na interface. Falha de criação antes de persistir upload ID mantém reserva para reconciliação manual; nunca presume espaço livre. Rascunhos com originais prontos permanecem até liberação ou exclusão.

Lifecycle complementar: abort de multipart incompleto (padrão R2 de 7 dias; avaliar 1 dia junto à reserva). **Não** excluir originais por lifecycle fixo de 90 dias: ignoraria liberação e renovação. Auditoria por 180 dias; download registrado indica solicitação, não recebimento completo. Painel exibe armazenamento usado/reservado.

## Evidências e limites

Suíte de 33 testes com Postgres 17 e workerd/Miniflare locais. Auth/Siteverify simulados; assinaturas S3 verificadas em simulador de tamanho/checksum/assinatura; upload/conclusão/exclusão usam R2 local. Miniflare gera ETags opacos, diferentes dos MD5 documentados para partes S3 reais.

Cobertura: anônimo/cruzado, IDs inválidos, IDOR, RLS mesmo com grant acidental, CSRF, JWT forjado/AAL1, MFA, senha/revogação/sessão/link expirados, Turnstile/rate limit, quota concorrente de 1 TB, retomada, adulteração de partes, original sintético de 32 MiB + 17 bytes com SHA-256 preservado, Range, ZIP64 extraído com CRC, cancelamento/falha de ZIP, liberação e exclusão idempotente. Limites máximos usam metadados: **não foram transferidos 40 GB ou 1 TB**.

No Supabase real, test/hosted-rollback.sql passou após a segunda migração; fixtures revertidas, eventos/arquivos zerados. Políticas CMS mantiveram mesmo hash antes/depois. Nenhum arquivo real foi usado em exclusões.

HTML/acessibilidade/referências das cinco páginas passaram. Painel conferido em preview sintético a 390/1280 px, sem transbordamento horizontal; não substitui teste do navegador com backend real. Varredura local: 237 commits/321 blobs e arquivos de trabalho, sem padrões de segredos. Não abrange forks, issues, logs antigos ou refs indisponíveis. npm audit: zero vulnerabilidades conhecidas nas versões resolvidas.

## Ponto exato de continuidade

1. Autorizar habilitação/cobrança do R2. Criar stoski-private-videos privado, r2.dev desligado, sem domínio público; CORS restrito e lifecycle de abort.
2. Token S3 restrito ao bucket. Gravar no cofre Worker: R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, SUPABASE_BACKEND_KEY, SUPABASE_PUBLIC_KEY, TURNSTILE_SECRET. Nunca enviar valores por chat/Git.
3. Turnstile para stoski-films.infotech-io.com.br, ações admin_login/event_login; preencher apenas sitekey pública na configuração.
4. Administradores cadastram TOTP. Validar dois eventos sintéticos no R2 real: assinatura/tamanho/checksum/expiração/CORS, upload/interrupção/retomada, reprodução, ZIP, revogação/logout/cron. Medir 40 GB/ZIP grande/CPU/memória/custo somente após autorizar consumo. Não usar dados reais como fixture.
5. Revisar/mesclar PR, publicar pacote público e Worker apenas em /private-video/*, ativando a flag após testes reais. Não apontar domínio inteiro ao Worker. Desativar flag também pausa cron.

Referências: [assinaturas R2](https://developers.cloudflare.com/r2/api/s3/presigned-urls/), [UploadPart/Content-MD5](https://developers.cloudflare.com/r2/api/s3/api/), [multipart/lifecycle](https://developers.cloudflare.com/r2/objects/upload-objects/), [ZipWriter](https://gildas-lormeau.github.io/zip.js/api/classes/ZipWriter.html), [limites Workers](https://developers.cloudflare.com/workers/platform/limits/).
