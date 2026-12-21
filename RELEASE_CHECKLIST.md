# Stoski Films — checklist de liberação

Atualizado em 18/12/2026. Publicar na `main` = publicar em produção (GitHub Pages).

## Pronto

- [x] Painel: login só com Google + código do Authenticator (AAL2).
- [x] Painel: entregas de vídeo dentro do painel.
- [x] Entregas: criar, enviar (multipart com MD5), links com PIN de 6–12 números, revogar, prorrogar, excluir.
- [x] Sala de Cinema: telão, tela cheia pelo player, celular e computador, download original, estados de acesso negado.
- [x] Sala de Cinema: contato no Instagram oficial (@stoski_films) em nova aba; seção de ZIP oculta quando indisponível; dicas recolhidas.
- [x] Limites: 500 GB no total e 50 GB por arquivo.
- [x] Retenção: cada entrega vale 90 dias por padrão (dá para prorrogar +30/+60/+90) e o cron do Worker apaga os filmes do R2 automaticamente quando a validade termina (funções `stoski_delivery_claim_expired` e `stoski_delivery_cleanup_files`, conferidas em 17/12/2026).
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
- [ ] Google OAuth: conferir Branding e status de publicação no Google Auth Platform, registrar a URL da política e publicar em produção, mantendo somente o escopo de identidade necessário. Console retornou HTTP 403 no navegador de trabalho; alteração não realizada.
- [ ] Proteção nativa contra senhas vazadas: permanece indisponível no plano Free; Lucas optou por manter o Free e reforçar o MFA. Não atualizar o plano nem alterar configurações globais de autenticação de outros sistemas.

## Homologação isolada — 18/12/2026

- [x] Worker de homologação aponta para o projeto Supabase e o bucket R2 exclusivos de homologação; `fetch_redirect_error` ativo. A versão de produção não foi alterada.
- [x] Credenciais R2 de leitura e escrita vinculadas apenas ao bucket de homologação.
- [x] Regressão local de 49,9 GB (arquivo esparso, API simulada): 2/2 testes, incluindo retomada e limite decimal de 50 GB.
- [x] Chave de serviço exclusiva do Supabase de homologação instalada e validada em 20/12; API com troca de link, sessão, galeria e download real. Produção e homologação usam credenciais e buckets distintos.
- [ ] Teste real de upload próximo de 50 GB e retomada após interrupção, exclusivamente em homologação com credenciais validadas e dados sintéticos.

## Limitação operacional conhecida

- O ZIP de servidor continua limitado a 1 MiB e 20 originais. A Sala de Cinema oferece ZIP64 local para coleções maiores (até 200 originais, 50 GB por arquivo, 500 GB no total), em navegador desktop com File System Access API. Sem suporte, o download individual continua disponível. O ZIP local requer espaço em disco, página aberta e sessão válida; não possui retomada automática.
- O teste real confirma o fluxo completo com arquivo pequeno, não o envio de 50 GB ou sua retomada após interrupção.

## Antes de qualquer deploy do Worker

Seguir `delivery/WORKER-DEPLOYMENT.md`: manter `fetch_redirect_error`, bindings, rota, cron e secrets.
