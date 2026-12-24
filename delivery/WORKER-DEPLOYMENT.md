# Stoski Films — implantação do Worker de entregas

Referência validada em 17/12/2026. O site estático e o Worker de entregas são publicados separadamente. Este repositório não deve ser utilizado para recriar o Worker sem o pacote de código-fonte e configurações de implantação efetivamente em produção.

## Requisito obrigatório de compatibilidade

O Worker de produção `stoski-films-delivery` usa `compatibility_date: "2026-12-09"` e exige:

```json
{
  "compatibility_date": "2026-12-09",
  "compatibility_flags": ["fetch_redirect_error"]
}
```

Inclua esses campos **na metadata da versão** ou na configuração de implantação efetivamente usada pelo Worker. Preserve outras flags já existentes. Não faça deploy de uma versão se ela remover esta flag ou incluir `no_fetch_redirect_error`. A partir de 2026-12-22, a funcionalidade é padrão se não houver opt-out, mas a data precisa ser validada antes de qualquer atualização.

Motivo: o backend usa `fetch(..., { redirect: "error" })` nas chamadas ao Supabase; sem o suporte a esse modo, chamadas válidas podem resultar em HTTP 503.

## Pré e pós-publicação

1. Conferir na Cloudflare a versão ativa, a data e as flags, sem acessar valores de secrets.
2. Verificar se a metadata a publicar mantém a flag, os bindings, a rota e as políticas existentes. Não criar um Worker vazio ou publicar apenas este documento como configuração.
3. Preservar a rota de produção `/api/delivery/v1/*`, bucket privado, cron, observabilidade e todos os secrets existentes. Não registrar tokens ou PINs em logs.
4. Conferir novamente os settings da versão ativa após a publicação. Testar uma requisição administrativa sem autenticação (deve ser rejeitada) e outra com sessão de administrador AAL2.
5. Validar criação, upload multipart, galeria com PIN, reprodução, download e revogação.
6. Se falhar, restaurar a versão anterior comprovadamente funcional, mantendo a regra de compatibilidade e os secrets. Não modificar recursos compartilhados do InfoTech Identity para corrigir problema específico do Worker.

## Homologação

Em 18/12/2026, foi publicada uma nova versão do Worker de homologação com o código já existente, a URL e a chave publicável do projeto Supabase exclusivo de homologação, bucket separado e `fetch_redirect_error`. As credenciais R2 foram criadas com leitura/escrita somente no bucket de homologação e instaladas como secrets. A versão ativa foi verificada (`41507f93`); a versão de produção permaneceu `c31eea47`.

Em 20/12/2026, a chave de serviço exclusiva foi instalada, com a versão isolada atualizada para 73853b77 e a flag preservada. O banco de homologação foi reativado e recebeu as funções de reserva e autorização equivalentes à produção, cota de 500 GB e contagens administrativas. Cron isolado configurado no minuto 27 de cada hora; produção mantém o minuto 17. A galeria abriu um link sintético de 1.540.000 bytes, confirmou download do R2 e perda de acesso após revogação. O pacote ZIP64 local foi validado separadamente em testes automatizados; o seletor de salvamento nativo não funcionou no navegador remoto. Não reutilizar a chave de produção nem promover a versão antiga.

## Retenção de 30 dias (22/12/2026)

- Muda somente o backend: `listUploads`, `purgeEvent`, `sweepOrphans` e `cleanup`, a listagem de entregas pela função `stoski_delivery_overview` e a remoção do objeto se um envio terminar com a entrega já encerrada. Rotas, contrato, bindings, secrets, cron e flag continuam iguais.
- **Exige a migração `20261222050000` antes do deploy**: sem ela, a rotina e a lista do painel falham.
- Publicar só o conteúdo (`PUT /accounts/{conta}/workers/scripts/{nome}/content`), que preserva secrets, bindings, rota e cron, e conferir os settings depois. SHA-256 do módulo sem a quebra de linha final: produção `fdb42c4cf3aefadfdf19edd2c7b160cf5a70edb4220bcd8121c85f00fd72872f`; homologação `6c5225347cb61b85b686ebfd57c495fecc3296555b10030e5d4289d4451a1cfb`.
- Produção em 22/12/2026: versão `7e1bfad6-c7c3-4715-96c4-f137f330580a`; bindings, secrets, assets, flag, observabilidade e cron conferidos iguais aos de `c31eea47`.
- O código-fonte continua fora deste repositório público. Teste local: `WORKER=/caminho/worker.mjs R2_ACCOUNT_ID=... node delivery/tests/retention.mjs`.

## Cópia semanal do banco (24/12/2026)

- Muda só o `scheduled`: depois da limpeza, `backup` grava a cópia da semana em `backup/v1/` (ver `docs/BACKUP-STOSKI.md`). Rotas, contrato, bindings, secrets, cron e flag iguais.
- Produção: versão `e5ae0b09-056d-42d5-b7fd-9127e84fa0bb`, SHA-256 do módulo `96dc1c1bf8734328462c5b7ed30f22fab2b7d3185de05bb2519e8c97df2104c4`. Para voltar atrás: `7e1bfad6-c7c3-4715-96c4-f137f330580a`.
- Homologação usa quatro módulos (`preview.mjs` é o principal); o backend está em `stage-backend.mjs`. Enviar os quatro juntos.
- Teste local: `WORKER=/caminho/worker.mjs R2_ACCOUNT_ID=... node delivery/tests/backup-nuvem.mjs`.

## Referências

- https://developers.cloudflare.com/workers/configuration/compatibility-flags/
- https://developers.cloudflare.com/workers/runtime-apis/fetch/

Este arquivo versiona o requisito e o procedimento de verificação. Ele **não é lido automaticamente pelo deploy** do Worker; o arquivo de implantação efetivo deve incorporar o requisito antes da próxima publicação.

## Homologação real de 17/12/2026 (produção)

- A reserva de upload foi corrigida no banco (UPDATE com WHERE na linha singleton). Depois, a consulta de partes ainda retornava 503.
- Foi criado um token de conta R2 com leitura/escrita **somente** em `stoski-films-privado` e substituídos conjuntamente os dois bindings secretos R2 do Worker; nenhum valor secreto foi registrado. A versão ativa `c31eea47-7bf5-4703-8679-6a42d3ec9d93` preserva `fetch_redirect_error`, os demais bindings e a observabilidade. Não revogar tokens antigos sem apurar dependências de outros projetos.
- Teste real pelo painel: MP4 sintético (180982 bytes), original e web, envio multipart 1/1, ambos concluídos. Link privado com PIN incorreto rejeitado e PIN válido aceito. Player 640×360 exibiu os 2 s completos; download original idêntico byte por byte ao arquivo de entrada, inclusive dentro do ZIP íntegro. Links de teste revogados e entrega sintética excluída do painel, com remoção física pelo cron. Antes da correção a leitura de mídia foi testada isoladamente com dois arquivos sintéticos colocados diretamente no R2; o teste final usou o envio normal.
- Limitação atual do Worker: ZIP de coleção só é elegível para até 1 MiB e 20 originais. O download individual não depende desse limite. Desde 20/12, em navegadores compatíveis, a interface pode gravar um ZIP64 local para as coleções grandes usando os downloads individuais autenticados.
- Os limites de 500 GB e 50 GB/arquivo são decimais. O teste não valida o envio de 50 GB nem recuperação após interrupção em múltiplas partes.

- A interface publicada passou a listar links persistentes (inclusive após recarregar) e atividades do servidor. O prazo do link no último dia é limitado ao horário exato de expiração do evento, sem ultrapassá-lo. PIN de 12 números também validado na criação.
