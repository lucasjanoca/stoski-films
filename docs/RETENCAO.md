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

O que permanece: título, datas, nome e e-mail do cliente, totais excluídos e auditoria (90 dias). Nome e e-mail só serão apagados quando `metadata_grace_days` for definido, com autorização do Lucas (hoje está vazio).

## Dados pessoais: situação atual e proposta (aprovada com condições)

**Decisão do Lucas em 22/12/2026:**

- Vídeos: mantidos a validade escolhida pelo Henrique e os 30 dias de guarda.
- Nome, e-mail, título e datas: exclusão 90 dias após a exclusão definitiva dos vídeos **aprovada com condições**. Só pode ser ligada depois da revisão jurídica e técnica e do alinhamento com o Henrique.
- Registro de atividade: continua em 90 dias até orientação jurídica.

**Nada novo foi ativado.** `metadata_grace_days` segue vazio. A coluna "Hoje" foi conferida no banco e no Worker de produção em 22/12/2026.

| Dado | Finalidade | Hoje | Quem apaga | Proposta e motivo |
| --- | --- | --- | --- | --- |
| Vídeos | entregar o trabalho | validade escolhida pelo Henrique + 30 dias corridos | automático, na rotina de hora em hora | manter; 30 dias permitem corrigir um vencimento esquecido |
| Envio incompleto | concluir o envio | 72 horas; partes órfãs, 7 dias no R2 | automático | manter |
| Nome e e-mail do cliente, título e datas | identificar a entrega e atender o cliente | **sem prazo** | ninguém | apagar 90 dias após a exclusão definitiva; cobre dúvidas e reclamações recentes |
| Links e PIN (só o código embaralhado) | controlar o acesso | 30 dias após o vencimento do link, ou na exclusão da entrega | automático | manter |
| Sessão do cliente | manter a sala aberta | até vencer | automático | manter |
| Registro de atividade (ação, data e entrega, sem IP) | segurança e suporte | 90 dias | automático | manter; por não ter IP, não atende à definição legal de registro de acesso, então ampliar o prazo não resolveria o Marco Civil |
| Registros técnicos do Worker na Cloudflare (data, hora, **IP**, navegador e localização aproximada) | investigar falhas e abusos | cerca de 7 dias | Cloudflare | decidir depois da orientação jurídica: reduzir ou criar registro de acesso próprio por 6 meses |
| IP, no banco | limitar tentativas | só um código embaralhado, por cerca de 1 hora | automático | manter, salvo orientação jurídica (abaixo) |
| Contas do painel (nome, e-mail) | autorizar administradores | enquanto ativas | administrador | revisar a cada 6 meses e ao fim do contrato |
| Histórico de versões do site | desfazer edições | sem prazo | ninguém | manter; não deve conter dados de clientes |

Depois da exclusão dos vídeos continuam guardados: nome e e-mail do cliente, título, datas, quantidade e tamanho excluídos, e o registro de atividade até completar 90 dias.

O e-mail do cliente é opcional: só preencher se for usado. Notas fiscais e contratos ficam fora deste sistema, com prazo próprio.

**Pedido de exclusão feito por um cliente:** o Henrique recebe e confere se há motivo legal para guardar algo; "Excluir entrega" apaga os vídeos em até uma hora; nome e e-mail são apagados pela InfoTech, a pedido dele. O painel não tem botão para essa parte.

### Quem responde pelo quê

| | Henrique | InfoTech |
| --- | --- | --- |
| Papel provável (LGPD, art. 5º) | controlador dos dados dos clientes dele: decide o que coletar, por quê e até quando | operadora desses dados; controladora dos que usa para os próprios fins, como contas e segurança |
| Tarefas | informar os clientes, ter base legal e autorização de imagem, definir a validade, responder aos titulares, guardar os originais | seguir as instruções dele, proteger o sistema, executar os prazos, avisar sobre incidentes, manter registro do que trata |

O papel real depende de quem decide na prática e do contrato, que ainda não existe. **A InfoTech não fica isenta por ser operadora:** pode responder junto se descumprir a lei ou as instruções (art. 42) e tem dever próprio de segurança (art. 46) e de registro das operações (art. 37).

### Para confirmar com advogado

1. Se o Marco Civil (art. 15) se aplica: ele manda o provedor de aplicações que seja pessoa jurídica, com atividade profissional e fins econômicos, guardar registros de acesso por 6 meses. A lei define esse registro como data e hora de uso a partir de um IP (art. 5º, VIII). O registro de atividade do sistema não tem IP; o da Cloudflare tem, mas dura cerca de 7 dias.
2. Os papéis acima e as cláusulas do contrato.
3. Se 90 dias para nome e e-mail bastam para eventuais reclamações.
4. Qual mecanismo de transferência internacional usar: o banco fica em Oregon (EUA) e os vídeos na região leste da América do Norte, e os termos padrão da Cloudflare e do Supabase não citam a LGPD.

### Para aplicar quando as condições forem cumpridas

Nome e e-mail: definir `metadata_grace_days = 90`; a rotina já existe e está testada. Registro de acesso, se for exigido: tabela separada da auditoria, com data, hora e IP, acesso restrito e exclusão aos 6 meses. Nos dois casos, atualizar a Política de Privacidade.

## Regra antiga do R2

A regra `filmes-90-dias`, que apagava o que estivesse em `filmes/` 90 dias após o envio, foi removida em 24/12/2026. A pasta estava vazia e nenhum vídeo foi afetado. Resta no bucket só a regra que cancela envios incompletos após 7 dias. **Nunca criar uma regra por idade para `delivery/v1/`**: ela ignoraria a validade e apagaria antes do prazo.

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
