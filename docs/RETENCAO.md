# Retenção e exclusão definitiva das entregas

## Regra

| Fase | Quando | Cliente | Henrique | Arquivos no R2 |
| --- | --- | --- | --- | --- |
| Disponível | até a data escolhida para a entrega | acessa | tudo | guardados |
| Acesso expirado — em retenção | do vencimento até 30 dias corridos depois | bloqueado na hora | reativar ou excluir | guardados, privados |
| Exclusão em processamento | a partir de 30 dias completos | bloqueado | só acompanha | sendo removidos |
| Falha na exclusão | se algo não pôde ser removido | bloqueado | só acompanha | nova tentativa automática |
| Exclusão definitiva | R2 confirmou que não sobrou nada | bloqueado | registro para controle | nenhum |

- Um dia são 24 horas. O banco guarda tudo em UTC; o painel mostra o horário de Brasília. A data escolhida vale até 23:59:59 de Brasília.
- "Excluir entrega" no painel, digitando EXCLUIR, é imediato e **não** passa pela retenção.
- Reativar exige uma data futura e reinicia a regra. Links já vencidos não voltam: é preciso criar outro.
- Os 30 dias ficam em `stoski_delivery_quota.retention_days`, que não aceita menos de 30.

## Como funciona

A rotina do Worker roda no minuto 17 de cada hora; portanto a exclusão começa em até uma hora depois do prazo.

1. `stoski_delivery_claim_expired` marca as entregas que completaram a retenção. A condição é reavaliada com a linha travada: se o Henrique reativar no mesmo instante, um dos dois vence, nunca ambos. Um gatilho recusa exclusão antecipada e reativação depois do início, venha de onde vier.
2. `stoski_delivery_purge_next` reserva uma entrega por 10 minutos. Execuções simultâneas pegam entregas diferentes; se a rotina cair, a reserva vence e outra termina.
3. O Worker cancela os envios incompletos (os do banco e os listados pelo próprio R2), apaga tudo que está em `delivery/v1/<entrega>/`, em lotes de até 1.000, e lista de novo. Isso inclui qualquer arquivo sem registro no banco. Arquivos registrados em outra entrega são preservados.
4. Só com a pasta vazia e sem envios pendentes `stoski_delivery_purge_done` conclui, apaga filmes, links e sessões e registra data, quantidade e tamanho.
5. Qualquer erro vai para `stoski_delivery_purge_failed`: nova tentativa em 50 minutos, depois 100, até 5 horas entre elas, sem desistir. O painel mostra a falha.
6. Uma vez por dia (06:17 UTC), a varredura remove objetos com mais de 48 h que não têm registro, apenas de entregas conhecidas pelo banco.

Hoje não existem miniaturas, capas ou fotografias no R2, os ZIPs são gerados durante o download sem ser gravados e as respostas usam `private, no-store`, então não há cache para limpar. Se um dia forem gravados derivados na pasta da entrega, a exclusão já os inclui.

O que permanece: título, datas, nome e e-mail do cliente, totais excluídos e auditoria (90 dias). Nome e e-mail só serão apagados quando `metadata_grace_days` for definido, com autorização do Lucas.

## Proposta para dados pessoais (aguarda decisão do Lucas e do Henrique)

| Dado | Hoje | Proposta |
| --- | --- | --- |
| Nome e e-mail do cliente, título e datas | sem prazo automático | apagar 90 dias após a exclusão definitiva; cobre dúvidas do cliente e reclamações recentes |
| Links e sessões | saem na exclusão definitiva | manter |
| Auditoria | 90 dias | manter; na limpeza, perde o vínculo com a entrega |
| Contas de administrador | enquanto autorizadas | revisar a cada seis meses |

Se houver nota fiscal ou contrato, esses documentos ficam fora deste sistema, no prazo legal deles. O e-mail do cliente é opcional: só preencher se for usado. A rotina já existe e está testada; ligar é definir `metadata_grace_days = 90`, e atualizar a Política de Privacidade.

## Vigilância

Somente leitura; o normal é nenhuma linha:

```sql
select id, title, purge_attempts, purge_error, purge_next_at from public.stoski_delivery_events
where purged_at is null and expires_at < now() - interval '30 days 12 hours';
```

Na Cloudflare, os registros `delivery_purged` e `delivery_purge_failed` aparecem nos logs do Worker, e a execução do cron fica marcada com erro quando algo falha.

## Publicação

Só com autorização expressa. Ordem **banco → Worker → site**; cada passo funciona com os anteriores.

1. Cópia com `supabase/backup/export.sql`, guardada em local privado.
2. Migração `20261222050000`. O Worker atual passa a respeitar os 30 dias imediatamente.
3. Worker, conforme `delivery/WORKER-DEPLOYMENT.md`. Conferir os settings e o próximo cron sem erro.
4. Merge na `main`. Conferir o painel com a conta do proprietário.

## Voltar atrás

| Parte | Como |
| --- | --- |
| Site | reverter o merge; o painel antigo funciona com o Worker novo |
| Worker | voltar para a versão `c31eea47` na Cloudflare; ela funciona com o banco novo |
| Banco | depois de voltar o Worker, `supabase/rollback/20261222050000_down.sql`. De propósito, mantém a espera de 30 dias |

Arquivos já excluídos definitivamente **não** têm recuperação: o R2 não guarda cópia. O Henrique deve manter os originais.
