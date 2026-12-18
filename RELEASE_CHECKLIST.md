# Stoski Films — checklist de liberação

Atualizado em 17/12/2026. Publicar na `main` = publicar em produção (GitHub Pages).

## Pronto

- [x] Painel: login só com Google + código do Authenticator (AAL2).
- [x] Painel: entregas de vídeo dentro do painel.
- [x] Entregas: criar, enviar (multipart com MD5), links com PIN de 6–12 números, revogar, prorrogar, excluir.
- [x] Sala de Cinema: telão, tela cheia pelo player, celular e computador, download original, estados de acesso negado.
- [x] Sala de Cinema: contato no Instagram oficial (@stoski_films) em nova aba; seção de ZIP oculta quando indisponível; dicas recolhidas.
- [x] Limites: 500 GB no total e 50 GB por arquivo.
- [x] Retenção: cada entrega vale 90 dias por padrão (dá para prorrogar +30/+60/+90) e o cron do Worker apaga os filmes do R2 automaticamente quando a validade termina (funções `stoski_delivery_claim_expired` e `stoski_delivery_cleanup_files`, conferidas em 17/12/2026).
- [x] Teste real ponta a ponta em produção (ver `TEST_RESULTS.md`).
- [x] 28/28 testes automatizados.
- [x] Configuração do Worker versionada sem secrets em `delivery/worker/wrangler.production.jsonc`.

## Depende do Lucas

- [ ] Aprovar e mesclar o PR desta versão (publica o site).
- [ ] Henrique entra no `/admin.html` com Google e cadastra o próprio Authenticator (o painel mostra o QR Code no primeiro acesso). Ninguém cadastra por ele.
- [ ] Depois que o Henrique tiver o Authenticator: ligar `enforce_mfa` em `private.stoski_security`, para que a edição do site também exija o código.
- [ ] Política de Privacidade: preencher `docs/politica-de-privacidade-infotech.md`, publicar no site da InfoTech e cadastrar o link no app OAuth para sair do modo Teste.
- [ ] Proteção contra senhas vazadas no Supabase (vale para todos os projetos do InfoTech Identity).
- [ ] Homologação separada: apontar o Worker `stoski-delivery-homolog` para o projeto Supabase "Stoski Delivery Homolog" e adicionar `fetch_redirect_error`. A Cloudflare recusa a mudança só de configuração porque a última versão desse Worker não está implantada; é preciso publicar uma versão nova dele, com a chave secreta do projeto de homologação.
- [x] Código-fonte do Worker (versão c31eea47) guardado fora do repositório público, no Google Drive do Lucas. O repositório é público, então o código do backend não fica nele.

## Antes de qualquer deploy do Worker

Seguir `delivery/WORKER-DEPLOYMENT.md`: manter `fetch_redirect_error`, bindings, rota, cron e secrets.
