# Stoski Films — checklist de liberação

Atualizado em 17/12/2026. Publicar na `main` = publicar em produção (GitHub Pages).

## Pronto

- [x] Painel: login só com Google + código do Authenticator (AAL2).
- [x] Painel: entregas de vídeo dentro do painel.
- [x] Entregas: criar, enviar (multipart com MD5), links com PIN de 6–12 números, revogar, prorrogar, excluir.
- [x] Sala de Cinema: telão, tela cheia pelo player, celular e computador, download original, estados de acesso negado.
- [x] Sala de Cinema: contato no Instagram oficial (@stoski_films) em nova aba; seção de ZIP oculta quando indisponível; dicas recolhidas.
- [x] Limites: 500 GB no total e 50 GB por arquivo.
- [x] Teste real ponta a ponta em produção (ver `TEST_RESULTS.md`).
- [x] 28/28 testes automatizados.
- [x] Configuração do Worker versionada sem secrets em `delivery/worker/wrangler.production.jsonc`.

## Depende do Lucas

- [ ] Aprovar e mesclar o PR desta versão (publica o site).
- [ ] Henrique entra no `/admin.html` com Google e cadastra o próprio Authenticator (o painel mostra o QR Code no primeiro acesso). Ninguém cadastra por ele.
- [ ] Depois que o Henrique tiver o Authenticator: ligar `enforce_mfa` em `private.stoski_security`, para que a edição do site também exija o código.
- [ ] Retenção de 90 dias: revisar `supabase/proposals/retencao-90-dias.sql` e aprovar antes de ativar.
- [ ] Política de Privacidade: preencher `docs/politica-de-privacidade-infotech.md`, publicar no site da InfoTech e cadastrar o link no app OAuth para sair do modo Teste.
- [ ] Proteção contra senhas vazadas no Supabase (vale para todos os projetos do InfoTech Identity).
- [ ] Homologação separada: apontar o Worker `stoski-delivery-homolog` para o projeto Supabase "Stoski Delivery Homolog" e adicionar `fetch_redirect_error`.
- [ ] Guardar o código-fonte completo do Worker no repositório (exportar pelo painel da Cloudflare ou wrangler).

## Antes de qualquer deploy do Worker

Seguir `delivery/WORKER-DEPLOYMENT.md`: manter `fetch_redirect_error`, bindings, rota, cron e secrets.
