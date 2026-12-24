# Stoski Films — checklist de liberação

Atualizado em 24/12/2026. Publicar na `main` = publicar em produção (GitHub Pages).

## Encerramento da 1.0.1 — 22/12/2026

- [x] PRs #18 e #19 integrados; site publicado no commit `f17c7e8`, tag `v1.0.1`.
- [x] Homologação em produção com entregas fictícias (`TEST_RESULTS.md`) e limpeza conferida no banco e no R2.
- [x] Nenhum link ativo; entrega "Aniversário" revogada e preservada.
- [x] Retenção de dados pessoais aprovada com condições, sem ativação (`docs/RETENCAO.md`).
- [x] Release v1.0.1 com título e notas; tag no commit homologado.
- [x] HTTPS obrigatório e TLS mínimo 1.2 na Cloudflare.
- [x] HSTS: conferência final em 24/12/2026. Política específica da Stoski Films de 365 dias, regra ativa e restrita ao hostname; zona com 30 dias, sem subdomínios nem preload. Redirecionamento HTTP e cabeçalho HTTPS confirmados no site e painel. Mantida deliberadamente, sem alteração em produção (`SECURITY.md`, `TEST_RESULTS.md`).
- [x] Cloudflare relida pela API em 24/12/2026, sem divergência: zona, regra de cabeçalhos, Worker `7e1bfad6` (bindings, flag e cron), bucket privado, CORS e 3 objetos com 26.857.880 bytes, iguais ao banco. A pasta `filmes/` do R2 está vazia.
- [x] Cópia semanal automática do banco no R2, publicada em 24/12/2026 (`docs/BACKUP-STOSKI.md`).
- [x] HSTS: verificação automática semanal (`.github/workflows/hsts.yml`) e `_headers` alinhado à política, sem `includeSubDomains`.

Com o Lucas: contrato e revisão jurídica. O kit de backup no Windows ficou opcional.

Depende do Henrique: teste acompanhado e aceite, celular físico, janela "Salvar como" do ZIP, imagens autorizadas e textos de Serviços.

## Pronto

- [x] Painel: login só com Google + código do Authenticator (AAL2).
- [x] Painel: entregas de vídeo dentro do painel.
- [x] Entregas: criar, enviar (multipart com MD5), links com PIN de 6–12 números, revogar, prorrogar, excluir.
- [x] Sala de Cinema: telão, tela cheia pelo player, celular e computador, download original, estados de acesso negado.
- [x] Sala de Cinema: contato no Instagram oficial (@stoski_films) em nova aba; seção de ZIP oculta quando indisponível; dicas recolhidas.
- [x] Limites: 500 GB no total e 50 GB por arquivo.
- [x] Prazo: o Henrique escolhe a validade de cada entrega (90 dias por padrão). Depois do vencimento, os arquivos ficam mais 30 dias em retenção e então são excluídos.
- [x] Teste real ponta a ponta em produção (ver `TEST_RESULTS.md`).
- [x] 28/28 testes automatizados (API simulada; não equivalem a um teste de arquivo de 50 GB).
- [x] Versão candidata publicada na `main` (referência `d6577cc`); deploy e verificação de qualidade concluídos.
- [x] Configuração do Worker versionada sem secrets em `delivery/worker/wrangler.production.jsonc`.
- [x] Código-fonte do Worker (versão c31eea47) guardado fora do repositório público, no Google Drive do Lucas. O repositório é público, então o código do backend não fica nele.

## Segurança e OAuth — 18/12/2026

- [x] Henrique e Lucas: contas ativas, proprietários, e-mail confirmado, TOTP verificado e sessão AAL2.
- [x] Painel publica via RPC `stoski_publish` com revisão esperada (commit `fa57527`); deploy e quality check aprovados; versão nova conferida no site.
- [x] MFA obrigatório habilitado em `private.stoski_security` após o deploy. Testes SQL com claims simulados para ambos os proprietários: AAL1 rejeitado, AAL2 autorizado, revisão incorreta retorna conflito sem mudar o conteúdo; UPDATE direto indisponível. Painel carregado normalmente após habilitação.
- [x] Política de Privacidade publicada e acessível: https://infotech-io.com.br/privacidade/ (site institucional; inclui InfoTech Identity e Stoski Films).
- [x] Google OAuth conferido em 21/12 (somente leitura): status **Testando**, com Lucas e Henrique como usuários de teste; nenhum escopo sensível ou restrito. Funciona para os dois; publicar não é requisito para o lançamento.
- [x] Login Google + TOTP usado de verdade em produção por Henrique (18/12) e Lucas (17 e 18/12): sessões `aal2`, métodos `oauth+totp`.
- [ ] Proteção nativa contra senhas vazadas: permanece indisponível no plano Free; Lucas optou por manter o Free e reforçar o MFA. Não atualizar o plano nem alterar configurações globais de autenticação de outros sistemas.

## Homologação isolada — 18/12/2026

- [x] Worker de homologação aponta para o projeto Supabase e o bucket R2 exclusivos de homologação; `fetch_redirect_error` ativo. A versão de produção não foi alterada.
- [x] Credenciais R2 de leitura e escrita vinculadas apenas ao bucket de homologação.
- [x] Regressão local de 49,9 GB (arquivo esparso, API simulada): 2/2 testes, incluindo retomada e limite decimal de 50 GB.
- [x] Chave de serviço exclusiva do Supabase de homologação instalada e validada em 20/12; API com troca de link, sessão, galeria e download real. Produção e homologação usam credenciais e buckets distintos.
- [x] 49,9 GB sintéticos gravados e conferidos **no R2 de homologação** em 21/12/2026 por Worker temporário, já removido (ver `TEST_RESULTS.md`).
- [ ] O mesmo tamanho pelo caminho completo: painel, login AAL2, URL assinada e R2. Exige um proprietário autenticado e um arquivo no computador dele.

## Limitação operacional conhecida

- O ZIP de servidor continua limitado a 1 MiB e 20 originais. A Sala de Cinema oferece ZIP64 local para coleções maiores (até 200 originais, 50 GB por arquivo, 500 GB no total), em navegador desktop com File System Access API. Sem suporte, o download individual continua disponível. O ZIP local requer espaço em disco, e página aberta. Desde 21/12 (branch de finalização) retoma sozinho após queda de internet e pausa, com botão Continuar, se a sessão terminar. Fechar a página ainda exige recomeçar: o navegador só confirma o arquivo no fim da gravação.
- O teste real confirma o fluxo completo com arquivo pequeno, não o envio de 50 GB ou sua retomada após interrupção.

## Antes de qualquer deploy do Worker

Seguir `delivery/WORKER-DEPLOYMENT.md`: manter `fetch_redirect_error`, bindings, rota, cron e secrets.

## Finalização — 21/12/2026 (branch `fix/finalizacao-20261221`, aguardando revisão)

Entra em produção ao fazer merge na `main`:

- [x] Upload: retomada lê todas as páginas de partes (antes, só as 100 primeiras; o resto era reenviado).
- [x] Upload: queda longa de internet não encerra o envio; nova tentativa automática a cada 30 s.
- [x] Upload: conclusão com prazo de 120 s e repetição segura; pausa durante o preparo da parte não deixa tarefa presa.
- [x] ZIP64: retomada por `Range` no byte exato, pausa por sessão encerrada e aviso de disco cheio.
- [x] Publicação: o site deixa de servir documentos internos, testes, migrações e configuração do Worker.
- [x] Portfólio: `evento.webp` estava truncado e o cartão "Presença" aparecia vazio; há um fundo abstrato provisório.
- [x] Retrato: 1,98 MB para 66 KB. Página 404 própria, link de privacidade no rodapé, teclado e leitor de tela nos cartões.
- [x] CI: testes de navegador, transferências reais locais e detecção de imagem truncada.

Precisa de autorização separada (banco de produção, já aplicada e testada em homologação):

- [x] (aplicada em produção em 22/12) `supabase/migrations/20261221233000_stoski_delivery_upload_window_and_pin_reset.sql`: prazo do envio de 24 h para 72 h e contador de PIN zerado no acerto.
- [x] (aplicada em produção em 22/12) `supabase/migrations/20261222003000_stoski_delivery_retention_and_cleanup.sql`: libera envios de entregas encerradas, evita fila travada por falhas e cria a retenção de metadados, **desligada**. Aplicar depois da anterior.
- [ ] Decidir em quantos dias apagar nome e e-mail de entregas encerradas (aprovado com condições: 90, ver `docs/RETENCAO.md`) e só então ligar `metadata_grace_days`.

Precisa do Henrique ou do Lucas:

- [ ] Google Auth Platform (opcional para o lançamento, afeta os outros sistemas InfoTech): preencher página inicial `https://infotech-io.com.br`, política `https://infotech-io.com.br/privacidade/`, domínio autorizado `infotech-io.com.br` e publicar. Não enviar logotipo, para não exigir verificação.
- [x] Os três vídeos de terceiros saíram do portfólio (conferido em produção em 22/12). Novos trabalhos entram pelo painel, só com material autorizado.
- [ ] Seletor nativo de salvamento do ZIP em Chrome e Edge reais (exige clique humano).
- [ ] Revisar os títulos da página Serviços: hoje "Completão / Vídeo na íntegra / Completo.".

Melhorias futuras, sem vulnerabilidade comprovada:

- [ ] Cada trecho reproduzido grava uma linha de auditoria; agrupar no Worker para poupar o banco gratuito.
- [x] Regra antiga `filmes-90-dias` removida do R2 em 24/12/2026, com autorização do Lucas; a pasta `filmes/` estava vazia. Ficou só a regra que cancela envios incompletos após 7 dias. A exclusão dos vídeos depende do cron: usar a consulta de vigilância abaixo e nunca criar regra por idade para `delivery/v1/`, que apagaria filmes de entregas prorrogadas.
- [x] Worker de teste `stoski-r2-test-20261218-a7f4` removido.
- [x] PRs antigos 7 e 9 encerrados.

## Retenção de 30 dias — branch `feat/retencao-30-dias-20261222`

Regra: vence o prazo escolhido → o cliente perde o acesso na hora → os arquivos ficam privados por mais 30 dias corridos, com reativação pelo painel → exclusão definitiva, só dada como concluída depois que o R2 confirma a pasta vazia. Detalhes e ordem em `docs/RETENCAO.md`.

- [x] Banco: migração `20261222050000`, reversão que mantém os 30 dias e trava contra exclusão antecipada.
- [x] Worker: exclusão por entrega, com confirmação, reserva, novas tentativas, auditoria e varredura diária de objetos sem registro.
- [x] Painel: cinco situações, datas, dias restantes, espaço, reativação e avisos.
- [x] Homologação: banco e Worker publicados e ensaiados com R2 real (ver `TEST_RESULTS.md`).
- [x] Produção: migração aplicada e Worker `7e1bfad6` publicado em 22/12/2026, com autorização do Lucas. Site publicado pelo PR #16 (`413597a`).
- [x] Política de Privacidade de infotech-io.com.br atualizada em 22/12/2026 com a retenção de 30 dias (repositório `infotech-site`).

## Revisão das migrações

| Ponto | Conclusão |
| --- | --- |
| PIN simultâneo | A linha do link é travada durante a verificação. 40 palpites ao mesmo tempo contam exatamente 5 e bloqueiam |
| Bloqueio | Continua definitivo após 5 erros seguidos; o PIN certo não o desfaz |
| Risco aceito | Quem tem o link, mas não o PIN, ganha até 4 palpites a cada acerto do cliente. Com 100 acertos, são 400 em 1 milhão: 0,04%. PIN de 8 números reduz a 0,0004% |
| 72 h | Um envio abandonado reserva cota por até 3 dias. Encerrar a entrega ou descartar o envio libera antes |
| Trava no banco | As alterações de tabela são rápidas (sem reescrever linhas), mas aplicar fora de um envio em andamento |
| Permissões | Só `service_role` executa as funções; a retenção não é acessível pelo site |

Consulta de vigilância, somente leitura; o normal é zero nas duas colunas:

```sql
select count(*) filter (where e.expires_at < now() - interval '30 days 12 hours') as filmes_retidos_alem_do_prazo,
       count(*) filter (where f.state <> 'ready' and f.expires_at < now() - interval '3 hours') as envios_presos
from public.stoski_delivery_files f join public.stoski_delivery_events e on e.id = f.event_id;
```

## Classificação das pendências — versão 1.0.0

- **P0:** nenhuma.
- **P1:** nenhuma. O PR #16 foi publicado e conferido em produção.
- **P2, não impedem o uso:** agrupar a auditoria de reprodução; remover o esquema vazio `stoski_video`; prazo para apagar nome e e-mail; dados da tela de login do Google; textos de Serviços; ensaio do ZIP e de um envio grande com pessoa no Chrome e no Edge; agendar o backup semanal.

## Plano de rollback

Roteiro completo, critérios e ordem em `docs/PUBLICACAO.md`. Resumo:

1. Site: `git revert -m 1 <merge>` na `main`; o GitHub Pages republica em poucos minutos. Não há mudança de contrato com o Worker, então a versão anterior volta a funcionar sem outro ajuste.
2. Banco (se a migração for aplicada): scripts testados em `supabase/rollback/`. Aplicá-las não apaga nada. Depois de ligar a retenção, os metadados já apagados não voltam.
3. Worker: voltar pela lista de versões da Cloudflare (`c31eea47` é a anterior à retenção). Com o banco novo, a versão antiga também respeita os 30 dias.
