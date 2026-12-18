# Stoski Films — resultados de testes

## 17/12/2026 — versão candidata (branch `rc/sala-de-cinema-final`)

### Testes automatizados (`node delivery/tests/run.mjs`, Chromium/Playwright, com supabase-js 2.120.0)

**28/28 aprovados.**

- Sala de Cinema (cliente), 12/12: troca de token por sessão, PIN errado e certo, link expirado,
  revogado, inexistente, limite de tentativas, erro do servidor, sem token, token malformado,
  sem conexão, celular sem rolagem horizontal e tela de carregamento acessível.
  Novo nesta versão: sem ZIP disponível a seção de coleção some, e o contato abre em nova aba
  apenas com endereço https.
- Painel de entregas (admin), 14/14: login exigido, portão 403/404, visão geral, criar entrega,
  upload multipart com pausa, retomada e cancelamento, bloqueio por cota, links com PIN e
  revogação, exclusão confirmada, prorrogação e uso no celular.
- Regras, 2/2: validação de upload, CRC32, formatação e bloqueio do modo demonstração fora
  de localhost/preview.

### Teste real em produção (feito antes desta versão, registrado em `delivery/WORKER-DEPLOYMENT.md`)

Envio multipart real, PIN errado rejeitado, PIN certo aceito, reprodução completa, download
original idêntico byte a byte (inclusive dentro do ZIP), revogação e exclusão com remoção
física pelo cron.

### Verificações somente leitura em 17/12/2026

| Item | Resultado |
| --- | --- |
| Worker `stoski-films-delivery` | Versão ativa c31eea47, `fetch_redirect_error` presente, cron `17 * * * *`, bucket privado, observabilidade ligada |
| Cota no banco | 500 GB (500.000.000.000 bytes) |
| Limite por arquivo | 50 GB no painel (`MAX_FILE_BYTES`) e no Worker |
| Tabelas de entregas | RLS ligado e sem políticas: só o Worker (chave de serviço) acessa |
| Operações administrativas | `stoski_delivery_admin()` exige sessão AAL2 e fator TOTP verificado |
| Henrique | Usuário existe, é `owner` ativo, ainda **sem** autenticador cadastrado |

### Não testado nesta rodada (motivo)

- Chamadas ao vivo à API de produção: o acesso de rede deste ambiente bloqueia o domínio.
- Envio de 50 GB e retomada após queda no meio de um arquivo grande.
- Homologação isolada: o Worker de homologação ainda usa o banco de produção.

## 18/12/2026 — regressão pontual de upload grande (local, API simulada)

**2/2 aprovados** com Node.js 24 usando `node --test delivery/tests/large-upload.mjs`.

- Limite exato de 50 GB decimais: 49,9 GB e 50 GB aceitos; 50 GB + 1 byte rejeitado. Reserva adicional de 1 byte que excede a cota também rejeitada.
- Arquivo esparso com tamanho lógico de 49.900.000.000 bytes; partes de 64 MiB conforme exemplo do contrato. Inicialização e retomada a partir das partes informadas pelo servidor simulado; envio apenas das partes faltantes, renovação de URL expirada, MD5 comparado ao Node para as partes lidas, ordenação das 744 partes na conclusão e remoção do registro local.
- O teste não transfere os 49,9 GB ao R2 e não confirma desempenho, CORS, persistência real nem comportamento do Worker com arquivo grande. O teste ponta a ponta real de 50 GB permanece pendente.
