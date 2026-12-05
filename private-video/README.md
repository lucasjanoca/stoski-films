# Vídeos privados — Stoski Films

Implementação no repositório existente de Henrique Stoski. O portfólio e o CMS
públicos continuam no GitHub Pages. Este módulo deve ser hospedado em um Worker
separado, em origem própria, com seus quatro arquivos de interface em `public/`.
Não apontar o domínio público inteiro para este Worker.

## Estado em 5 de dezembro de 2026

- Schema `stoski_video` aplicado no Supabase já usado pelo site, sem alterar o CMS.
- Nove tabelas com RLS habilitado e forçado; nenhum acesso concedido a `anon` ou
  `authenticated`. A RPC pública aceita apenas o backend (`service_role`).
- Dois administradores existentes cadastrados na lista privada. Ambos ainda
  precisam cadastrar MFA para usar o módulo. Nenhum cadastro MFA foi feito em nome deles.
- Worker e telas implementados e compilados localmente; **não publicados**.
- `PRIVATE_VIDEO_ENABLED=false`, sem domínio de produção ou segredos no código.
- Cloudflare respondeu HTTP 403 / código 10042 ao listar R2: serviço não habilitado.
  Nenhum bucket, contratação, assinatura ou recurso cobrável foi criado.
- A autenticação real, o Turnstile real e o armazenamento remoto ainda não foram
  validados de ponta a ponta. Não entregar este estado como plataforma liberada.

## Controles implementados

O cliente recebe um identificador aleatório de evento e uma senha exclusiva
(mínimo 20 caracteres; a interface gera 24 bytes aleatórios). O backend valida
Turnstile, limites de tentativas e PBKDF2-SHA256 com salt individual. A senha
nunca aparece no CMS público nem pode ser consultada novamente.

A sessão do cliente usa segredo de 256 bits em cookie `__Host-`, `Secure`,
`HttpOnly`, `SameSite=Strict`, validade máxima de 12 horas. Só o hash é armazenado.
Toda consulta de evento, emissão de link e leitura de mídia verifica evento,
versão de acesso, sessão, expiração e vínculo do arquivo. Mutação exige a origem
exata. Não há CORS aberto. Respostas privadas usam `no-store` e `no-referrer`.

Links de mídia têm cinco minutos e exigem também a sessão que os emitiu. Não são
URLs públicas do R2 nem links S3 que continuariam válidos após uma revogação.
Revogar o evento, alterar a senha ou sair invalida as próximas requisições.
Uma transferência já iniciada pode terminar; bytes já recebidos não podem ser
recolhidos. Os clientes autorizados ainda podem compartilhar os arquivos baixados.

O administrador entra pelo backend com Supabase Auth e confirma TOTP. Tokens de
acesso ficam apenas em cookie protegido; refresh tokens não são entregues ao
navegador nem persistidos. Após a expiração do JWT, é necessário entrar novamente.
Cada operação exige `aal2`, sessão presente em `auth.sessions`, usuário habilitado,
admin ativo no CMS e na lista independente `stoski_video.admins`. Permissões do
CMS antigo não conseguem cadastrar um novo administrador de vídeos.

O rate limiting é atômico no Postgres, compartilhado por todas as instâncias:
240 requisições/minuto/IP, 8 logins de evento/minuto/IP, 20 tentativas/minuto/evento,
5 logins administrativos/minuto/IP e 8 operações MFA/minuto/IP. Falha de banco ou
Siteverify nega acesso. Siteverify exige ação e hostname corretos; hashes dos
tokens aceitos impedem reutilização local por até um dia.

## Uploads, capacidade e expiração

- Capacidade exclusiva do Henrique: **1 TB decimal = 1.000.000.000.000 bytes**.
- Arquivo individual: até 250.000.000.000 bytes. Partes de 32 MiB (última menor),
  no máximo 7.451 partes nesse limite. Os originais não são transcodificados.
- Uma trava de linha serializa reservas de espaço. A soma inclui arquivos prontos,
  uploads pendentes, interrompidos e aguardando exclusão.
- O servidor verifica o número e o tamanho efetivo de cada parte, guarda os ETags
  retornados pelo R2 e confere o tamanho final antes de liberar o arquivo.
- O navegador guarda apenas o identificador e a referência local do envio, sem
  senha/token. Reescolher o mesmo original permite continuar partes confirmadas.
- Reservas expiram em 24 horas. O job aborta multipart abandonado e exclui objetos.
  Espaço só é liberado após confirmação do R2. Uma reserva sem upload ID por falha
  no momento de criação é mantida para reconciliação manual; não se presume espaço livre.
- Eventos expiram 90 dias após criação. Renovação, antes da expiração, define mais
  90 dias a partir do momento da renovação. Expiração bloqueia acesso imediatamente;
  o job tenta excluir a cada 15 minutos, em lotes de dez, repetindo em caso de falha.
- A trava do evento serializa renovação e início da exclusão. Não há renovação
  depois que o evento expirou ou entrou em exclusão.
- Histórico registra logins permitidos/negados, emissão de links, reprodução,
  download solicitado, reservas, uploads concluídos, revogação, renovação e exclusão.
  Um registro de download significa requisição autorizada, não prova de recebimento completo.
  Retenção: 180 dias. Logs do Worker não incluem URL, cookies, senhas ou corpos.

O limite de 1 TB é de armazenamento reservado por esta aplicação; não constitui
um teto financeiro de operações/requests. Não conectar outros gravadores ao bucket.

## Validação executada

`npm run test:security` executa 26 testes usando Postgres 17 local e workerd com R2
local. Os limites de segurança do banco e as operações R2 são reais nesses runtimes;
as respostas externas de Supabase Auth e Turnstile são simuladas para testar sucesso,
falha e replay. Miniflare acompanha a versão empacotada no Wrangler; o runtime local
usa compatibility date 2026-12-01 e o alvo de publicação 2026-12-05.

Inclui acesso anônimo/cruzado, IDs inválidos, cookie ausente, token administrativo
forjado, AAL1, sessão revogada, admin removido, RLS com grant acidental, CSRF,
Turnstile inválido/repetido, concorrência de quotas/rate limit, links expirados,
troca de senha, logout, Range/suffix, partes fora do limite, retomada, falha entre
conclusão R2 e confirmação SQL, expiração, exclusão efetiva e reservas órfãs.
Um original sintético de 32 MiB + 17 bytes passou por duas partes e preservou SHA-256.
As reservas concorrentes testaram 1 TB de metadados, sem transmitir 1 TB.

No Supabase real, `test/hosted-rollback.sql` passou e desfez todas as fixtures.
A chamada anônima à RPC real retornou HTTP 401 / SQLSTATE 42501.
Depois do teste, eventos e arquivos permaneceram zerados. Hashes de conteúdo e
políticas do CMS ficaram iguais; o site público retornou HTTP 200.

Varredura por padrões: 236 commits e 299 blobs históricos disponíveis localmente,
mais arquivos de trabalho; nenhum segredo identificado. Isso não abrange issues,
logs históricos do GitHub Actions, forks ou refs não acessíveis. `npm audit` retornou
zero vulnerabilidades conhecidas nas dependências resolvidas. O Worker não tem
dependências npm de produção. O empacotamento público contém 27 arquivos idênticos
aos originais, sem backend, SQL, testes ou dependências.

## Antes de liberar

1. Obter autorização para habilitar R2 e eventual cobrança por consumo. Criar
   `stoski-private-videos`, manter `r2.dev` desabilitado, sem domínio público,
   sem CORS aberto e verificar acesso anônimo negado. Configurar abort de multipart
   como defesa adicional; não aplicar lifecycle de exclusão de originais aos 90 dias,
   pois a renovação é controlada pelo banco.
2. Definir a origem privada e usar o mesmo hostname exato no Worker e no Turnstile.
   Criar/configurar o widget com ações `event_login` e `admin_login`.
3. Gravar `SUPABASE_BACKEND_KEY`, `SUPABASE_PUBLIC_KEY` e `TURNSTILE_SECRET` no
   cofre de segredos do Worker. Preferir uma chave secreta Supabase exclusiva deste
   backend. Ela continua tendo privilégios do projeto compartilhado; proteger seu acesso.
   Nunca enviar os valores por chat, GitHub ou variáveis públicas do frontend.
4. Cadastrar MFA pelos próprios administradores. A lista privada é administrada
   por operador de banco autorizado; não sincronizar automaticamente novas pessoas do CMS.
5. Validar em ambiente separado antes de ativar: login real, MFA, token Turnstile
   aceito uma vez e replay negado, bucket privado, cookies HTTPS, isolamento entre
   dois eventos, Range, revogação, cron e falhas de rede. Testar os arquivos reais
   de 30–50 GB e os casos de 150–250 GB, latência, CPU, memória, mobile e custos.
6. Publicar em origem separada, verificar bindings e logs, só então ativar a flag.
   O CMS público não depende dessa ativação. Desativar a flag bloqueia o módulo e
   pausa o job; nenhuma migração reversa destrutiva é necessária para desativação.

## ZIP64 sob demanda

Avaliação: tecnicamente possível por streaming no formato ZIP64, método STORE
(sem recompressão), mantendo somente os originais no R2. ZIP comum de 32 bits não
é adequado aos volumes previstos. Não foi implementado nem habilitado o botão
"baixar todos": faltam teste real de 150–250 GB, CRC32, memória/CPU, interrupção,
retomada e compatibilidade dos descompactadores usados pelos clientes.

Uma conexão interrompida durante ZIP dinâmico pode exigir regeneração. Um ZIP
temporário no bucket seria outra cópia e precisaria de reserva atômica adicional,
prazo curto e autorização de custo; não foi criado. A entrega atual prioriza o
download individual original com Range. Nenhuma contratação para ZIP foi realizada.

Referências: [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/),
[multipart](https://developers.cloudflare.com/r2/objects/upload-objects/),
[limites Workers](https://developers.cloudflare.com/workers/platform/limits/),
[Turnstile](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/),
[Supabase MFA](https://supabase.com/docs/guides/auth/auth-mfa),
[RLS](https://supabase.com/docs/guides/database/postgres/row-level-security),
[especificação ZIP64 da PKWARE](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT).
