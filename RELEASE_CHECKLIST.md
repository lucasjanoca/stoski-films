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

## Depende do Henrique

- [ ] Entrar no `/admin.html` com Google e cadastrar o próprio Authenticator (o painel mostra o QR Code no primeiro acesso). Ninguém cadastra por ele.

## Depende do Lucas

- [ ] Depois que o Henrique tiver o Authenticator: ligar `enforce_mfa` em `private.stoski_security`, para que a edição do site também exija o código.
- [ ] Política de Privacidade: preencher `docs/politica-de-privacidade-infotech.md`, publicar no site da InfoTech e cadastrar o link no app OAuth para sair do modo Teste.
- [ ] Proteção contra senhas vazadas no Supabase (vale para todos os projetos do InfoTech Identity).

## Homologação isolada — 18/12/2026

- [x] Worker de homologação aponta para o projeto Supabase e o bucket R2 exclusivos de homologação; `fetch_redirect_error` ativo. A versão de produção não foi alterada.
- [x] Credenciais R2 de leitura e escrita vinculadas apenas ao bucket de homologação.
- [x] Regressão local de 49,9 GB (arquivo esparso, API simulada): 2/2 testes, incluindo retomada e limite decimal de 50 GB.
- [ ] Configurar e validar a chave de serviço exclusiva do Supabase de homologação. A versão ativa não contém essa chave; não reutilizar a credencial da produção nem a versão antiga de origem incerta.
- [ ] Teste real de upload próximo de 50 GB e retomada após interrupção, exclusivamente em homologação com credenciais validadas e dados sintéticos.

## Limitação operacional conhecida

- O ZIP de coleção só é elegível para até 1 MiB e 20 originais no Worker atual. Para filmes grandes, usar o download individual. A interface não exibe a opção ZIP quando a API sinaliza indisponibilidade.
- O teste real confirma o fluxo completo com arquivo pequeno, não o envio de 50 GB ou sua retomada após interrupção.

## Antes de qualquer deploy do Worker

Seguir `delivery/WORKER-DEPLOYMENT.md`: manter `fetch_redirect_error`, bindings, rota, cron e secrets.
