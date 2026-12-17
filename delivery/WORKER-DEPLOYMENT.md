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

`stoski-delivery-homolog` tem bucket separado mas aponta para o mesmo banco InfoTech Identity da produção. Não executar gravação de teste nele até que dados de homologação estejam isolados. Não promover automaticamente uma versão candidata desconhecida. Em 17/12/2026, a API da Cloudflare recusou o patch da flag porque a última versão do Worker não está implantada. A revisão das versões é necessária antes de aplicar a configuração de compatibilidade nesse ambiente.

## Referências

- https://developers.cloudflare.com/workers/configuration/compatibility-flags/
- https://developers.cloudflare.com/workers/runtime-apis/fetch/

Este arquivo versiona o requisito e o procedimento de verificação. Ele **não é lido automaticamente pelo deploy** do Worker; o arquivo de implantação efetivo deve incorporar o requisito antes da próxima publicação.
