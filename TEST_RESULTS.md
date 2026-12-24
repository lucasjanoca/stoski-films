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

## 20/12/2026 — ZIP64, homologação e revisão do site

- **33/33** testes de navegador com API simulada, Chromium e SDK Supabase versão 2.120.0: regressão completa, ZIP64 local/gravação cancelada, contagens administrativas e carregamento do catálogo de orçamento.
- **8/8** testes de ZIP64 com a opção `ZIP64_SPARSE=1`: coleção sintética acima de 4 GiB gravada em fluxo, CRC e offsets verificados por Python zipfile, sem guardar a mídia inteira em RAM.
- **2/2** testes de upload grande: limites decimais e arquivo lógico de 49,9 GB com retomada simulada; não é uma transferência real de 49,9 GB.
- Homologação real: dois originais sintéticos, 1.540.000 bytes no R2 isolado, link trocado por sessão, galeria e botão ZIP64 exibidos, download individual de 1.200.000 bytes com MD5 idêntico ao objeto no R2. Link revogado e acesso encerrado. Objetos sintéticos excluídos; registro de teste expirado e marcado para a limpeza. O seletor nativo de salvamento não pôde ser usado no navegador remoto; a gravação ZIP completa foi validada localmente e com destino simulado.
- Banco isolado: cota 500 GB, reserva lógica de 50 GB aceita e 50 GB + 1 byte rejeitado com rollback. Contagens de arquivos/links adicionadas à RPC de armazenamento; execução indisponível para anon/authenticated. Produção mantém a versão do Worker e recebeu somente a alteração aditiva da RPC de contagens.
- Revisão ao vivo: páginas Início, Portfólio (filtros e player), Serviços (categorias) e Contato (pré-seleção e resumo sem enviar WhatsApp); painel com sessão existente e visão geral de entregas.
- Limitações: Chrome/Edge desktop compatível para ZIP64 local, espaço em disco e sessão válida; sem retomada da coleção. Não foi efetuada transferência de 50 GB nem novo login Google/MFA por Henrique. Vídeos demonstrativos do portfólio devem ser substituídos pelo material autorizado do cliente.

## 21/12/2026 — finalização (branch `fix/finalizacao-20261221`)

Três níveis, que não se substituem: **simulado** (API falsa), **transferência local** (bytes reais no Chromium, servidor local com o contrato do Worker) e **ambiente real** (Supabase/Cloudflare).

### Simulado

- **33/33** testes de navegador (`delivery/tests/run.mjs`) e **15/15** de Node (`ZIP64_SPARSE=1`).
- Regressões novas executadas também contra o código anterior: as 3 de upload falham nele. Com 2.970 de 2.975 partes prontas, a versão anterior reenviava 2.875 partes; a nova envia 5.

### Transferência local (`delivery/tests/large-transfer.mjs`)

| | Upload | ZIP64 |
| --- | --- | --- |
| Bytes | 49.900.000.000 (2.975 partes de 16 MiB) | 6.000.005.010, 25 arquivos, o maior com 5,64 GB |
| Interrupções | pausa, servidor fora por 40 s, 3 conexões cortadas, 4 URLs expiradas, aba fechada em 60% | 3 conexões cortadas, sessão encerrada no meio |
| Resultado | concluído; 0 partes reenviadas, 0 MD5 inválidos | concluído; 3 retomadas no byte exato |
| Integridade | MD5 das 2.975 partes e composto `3edabd45bd630ad8c3c96fa5b50f5720-2975` iguais à origem | SHA-256 e CRC dos 25 arquivos iguais, lidos por Python zipfile |
| Tempo e memória | 1.156 s; pico de 791 MB no navegador | 61 s; pico de 644 MB no navegador |

Cancelamento: chama `abort`, remove o registro local e o envio some do servidor. Não valida CORS, desempenho nem limites do R2. No ZIP, o destino foi um arquivo real do navegador (OPFS), não o seletor nativo.

### Ambiente real

- Homologação (SQL com rollback): 50 GB aceito e +1 byte recusado; cota de 500 GB cheia recusa 1 byte; envio vencido entra na limpeza; 41ª tentativa por minuto recusada; 5 erros seguidos de PIN bloqueiam até o PIN certo; 12 erros intercalados com acertos não bloqueiam; prazo do envio em 72 h.
- Produção, somente leitura: rotas administrativas e de arquivos sem sessão retornam 401; JWT forjado e token inválido recusados; HSTS, `nosniff` e `X-Frame-Options: SAMEORIGIN` presentes; bucket sem domínio público; CORS do R2 restrito ao site; MFA obrigatório ativo; tabelas de entregas sem acesso para `anon` e `authenticated`.
- Todas as páginas em 1366 px e iPhone 13, com o conteúdo publicado: sem rolagem horizontal, erros de console ou violações axe (WCAG 2.1 A/AA), exceto rótulos de botões da Sala de Cinema que não repetem o texto visível literalmente.

### Carga real no R2 de homologação — 49,9 GB

Worker temporário `stoski-homolog-carga-20261221`, sem URL pública e com acesso só a `stoski-delivery-homolog`. Grava pelo binding do R2; **não** passa por navegador, login nem URL assinada.

| Item | Resultado |
| --- | --- |
| Gravação | 49.900.000.000 bytes, 2.975 partes de 16 MiB, com retomada do mesmo envio em várias execuções |
| Integridade | MD5 informado pelo R2 igual ao calculado fora da Cloudflare em 2.975/2.975 partes; ETag final `f65ec83f263a771e06d1059b8408fb75-2975` igual ao esperado |
| Leitura | posição conferida nas 2.975 partes; hash completo de 100 partes, com a primeira e a última. A amostra previa cerca de 120 e parou no limite de CPU |
| Desempenho | cerca de 57 MB/s nos trechos contínuos; união das partes em 2,0 s; parte mais lenta em 4,6 s |
| Erros | 2 erros internos passageiros do R2 (10001), recuperados ao repetir; o painel também repete falhas 5xx |
| Recusas esperadas | conclusão com parte faltando (10025); envio de parte após cancelar (10024) |
| Limpeza | objeto, estado e Worker excluídos; bucket sem objetos |
| Custo | dentro da cota: cerca de 1,7 GB-mês e 6,5 mil operações; cobrança prevista zero |

O corte repetido em 2,05 s de CPU indica Workers no plano gratuito. O plano não pôde ser lido pela API (403).

### Banco, retenção e exclusão

- `supabase/tests/delivery-db.sh`: **32/32** em Postgres local, incluindo reversão das duas migrações e restauração a partir de cópia, com sessões concorrentes (40 palpites de PIN, corrida entre acerto e erros, revogação durante a espera, 30 reservas simultâneas de 50 GB).
- Homologação real: o cron do Worker existente apagou do R2 um arquivo de entrega vencida e, com prazo zero só para o teste, os metadados do cliente. A entrega vigente e seu arquivo permaneceram. Prazo devolvido a desligado e dados sintéticos removidos.
- Produção, somente leitura: nenhum filme vencido pendente e nenhum envio preso.

### Não testado

- Upload de 50 GB pelo painel até o R2, seletor nativo no Chrome e no Edge e disco realmente cheio (só simulado).

### Revisão final — PR #13

- GitHub Actions aprovado no commit `ca5886c`: inclui 33 testes de navegador, 15 de Node, banco e transferências locais.
- Login Google + TOTP real dos dois proprietários confirmado pelas sessões registradas em produção.
- Produção: nenhum envio em andamento; Worker sem erros de 18 a 22/12; bucket sem acesso público.

## 22/12/2026 — retenção de 30 dias (branch `feat/retencao-30-dias-20261222`)

Só dados sintéticos. Nada foi alterado em produção.

### Local, com o código real do Worker (Postgres 16 e R2 simulado com falhas)

`delivery/tests/retention.mjs`, **24/24**, três rodadas seguidas:

| Cenário pedido | Resultado |
| --- | --- |
| 1. Dentro do prazo | intacta |
| 2. Recém-expirada | em retenção, exclusão prevista para exatamente 30 dias depois |
| 3. 29 dias, e 29 d 23 h 59 min | nada excluído |
| 4. 30 dias completos | excluída e auditada |
| 5. Reativação na retenção | acesso volta e a contagem reinicia |
| 6. Acesso após o vencimento | sala, sessão, download, reprodução, ZIP e link recusados |
| 7. Exclusão de todos os objetos | registrados, sem registro, fora da pasta e envios incompletos |
| 8. Falha parcial | não conclui, registra o erro e mostra a falha |
| 9. Nova tentativa automática | respeita a espera e termina o que faltou |
| 10. Execuções simultâneas | oito ao mesmo tempo, cada entrega concluída uma única vez |
| 11. Reativação junto com a exclusão | 40 corridas por rodada, sempre um só vencedor; reativação venceu de 9 a 11 |
| 12. Arquivos de outra entrega | preservados |
| 13. Coleção grande | 25.000 objetos em 25 lotes |
| 14. Órfãos | nenhum; varredura remove só o antigo, sem registro e de entrega conhecida |
| 15. Entregas existentes | encerradas antes são finalizadas; exclusão manual segue imediata |

Também: R2 que confirma sem apagar, listagem fora do ar, banco fora do ar no meio e conclusão repetida. Com o Worker **antigo** e o banco novo, nada é excluído antes dos 30 dias.

- Banco: `supabase/tests/delivery-db.sh`, 38 verificações, incluindo reversão que mantém os 30 dias e restauração de cópia do formato antigo.
- Navegador: 41/41, com seis testes novos de retenção. Node: 14/14.

### Homologação real (Supabase, Worker, cron e R2)

Funções do banco e módulo do Worker com hash idêntico ao testado. Oito entregas com datas simuladas e 36 objetos de 5 bytes. No cron de 04:27 UTC, um invólucro temporário rodou duas execuções ao mesmo tempo, abriu um envio incompleto de 5 MB, provocou uma falha e tentou reativar duas entregas durante a exclusão:

| Entrega | Resultado no R2 e no banco |
| --- | --- |
| No prazo | 3 arquivos preservados; um deles estava na pasta de uma entrega excluída |
| Recém-expirada e 29,9 dias | 6 arquivos preservados, em retenção |
| 30 dias | 5 objetos removidos (2 sem registro) e o envio incompleto cancelado |
| Paginação forçada de 4 em 4 | 11 objetos removidos |
| Falha provocada | 1 objeto removido, 2 restantes, situação "Falha na exclusão", nova tentativa agendada |
| Corrida 1 / corrida 2 | reativação venceu e os arquivos ficaram / exclusão venceu e a reativação foi recusada |
| Objeto sem registro | o antigo foi removido e o recente ficou |

Sessão já aberta na sala privada: 200 antes do vencimento; 401 em sala, sessão, ZIP e download logo depois; 200 ao reativar.

A exclusão que havia falhado foi concluída às 04:42 UTC pelo Worker final, na segunda tentativa, sem ação manual sobre os arquivos (os 50 minutos de espera foram adiantados no banco para não aguardar o próximo ciclo). Depois disso, cron devolvido ao minuto 27, invólucro removido e bucket de homologação esvaziado. As linhas sintéticas do banco de homologação foram apagadas às 05:00 UTC: tudo zerado.

Não testado com pessoa: telas novas do painel com login real de proprietário (AAL2), que dependem da publicação.

### Produção — 22/12/2026, a partir de 05:00 UTC

Uma entrega sintética isolada, no painel real com login Google e autenticador (AAL2):

| Etapa | Resultado |
| --- | --- |
| Banco | 10 funções com hash idêntico ao testado; 4 entregas, 1 vídeo, 10 links e 56 registros preservados; nenhuma entrega real na fila de exclusão |
| Worker | hash do módulo conferido; configuração idêntica à versão anterior |
| Criar entrega com prazo de 15 dias e enviar vídeo web (95 KB) e original (12,6 MB) | concluído |
| Link com PIN: errado / certo | recusado / sala aberta |
| Reprodução, download dos dois arquivos | vídeo tocou; SHA-256 idêntico |
| `Range` válido, fora do arquivo, arquivo de outra entrega, caminho manipulado | 206, 416, 404, 400 |
| Vencimento com a sala aberta | 401 em sala, sessão, ZIP, reprodução e download |
| Reativar pelo painel | acesso volta |
| Revogar | 401 imediato, link inutilizado |
| 29 dias e 21 horas (transação desfeita) | não entra na exclusão; tentativa forçada recusada pelo banco |
| 30 dias completos, cron de 05:17 UTC | 2 arquivos (12,7 MB) removidos e confirmados na primeira tentativa; Worker sem erro; no R2 restou só o arquivo vigente |
| Painel novo após o merge do PR #16 (`413597a`) | arquivos servidos com hash idêntico ao testado, sem erro no console; retenção, exclusão e entrega vigente corretas |
| Reativar pelo painel novo | confirmação, nova data e criação de link |
| Limpeza | cinco entregas fictícias apagadas; entrega vigente preservada |

CI do PR #16 aprovado no commit `545aee2`. ZIP não repetido nesta entrega: valem os testes de 22/12 da publicação anterior e os de navegador, sem mudança nesse código.

## Backup semanal em Windows — 22/12/2026

Executado em Windows real (GitHub Actions, PowerShell 5.1.26100, PostgreSQL 17.12) contra um banco local descartável com TLS, pelo fluxo `Backup Windows` (execução 51063558902). Não é a instalação no computador do Lucas, que depende da senha do banco.

| Verificação | Resultado |
| --- | --- |
| Instalar o cliente PostgreSQL pelo winget | `pg_dump`, `psql` e `pg_restore` presentes; nenhum servidor instalado |
| Senha do banco errada | erro explicado e nada agendado |
| Instalação completa | primeiro backup com sucesso; tarefa no domingo às 06:00, com execução posterior se o PC estava desligado |
| Comando exato da tarefa agendada | gera outro backup |
| Senhas e pastas | senhas ilegíveis na configuração; sem acesso de outros usuários comuns |
| Restauração em banco isolado | aprovada; nenhum dado de outro sistema na cópia |
| Senha errada, arquivo adulterado, banco ocupado, destino Supabase | recusados |
| Banco fora do ar | falha registrada, aviso na tela, cópias boas preservadas |

## Originais múltiplos e cancelamento de envio — 22/12/2026

Defeitos achados na validação feita com o Codex e reproduzidos de forma independente: os 4 testes novos (3 de navegador, 1 de Node) falham na versão publicada `9ab27ab` e passam com a correção. API e R2 simulados.

## Homologação da 1.0.1 em produção — 22/12/2026

Site, Worker `7e1bfad6`, Supabase e R2 reais, com duas entregas fictícias ("TESTE v1.0.1 - A" e "- B"), no navegador do Lucas. Base: `e0d1f5e`; 34 arquivos publicados com hash idêntico ao commit.

| Verificação | Resultado |
| --- | --- |
| Criar entrega, enviar versão web (0,6 MB) e originais (9,6 e 34,6 MB) | prontos |
| Recarregar a página no meio do envio de 34,6 MB e retomar | a parte já recebida foi mantida; só as outras duas foram reenviadas |
| Cancelar sem rede, depois com rede | pendência preservada, depois removida; nenhuma reserva ou objeto restante |
| Descartar envio já pronto (`409 UPLOAD_STATE`) | pendência removida, arquivo mantido |
| Cota | igual à soma dos arquivos, byte a byte |
| Trocar rápido de A para B; link de A criado com atraso | nada de A na tela de B; aviso para revisar |
| PIN errado e certo; queda logo após o PIN | sala reaberta sem repetir o PIN |
| Reproduzir e avançar | sem erro |
| Baixar os dois originais e o ZIP | SHA-256 idênticos; `Range` 206 e 416 |
| Sessão de A pedindo arquivo de B, e o contrário | 404 |
| Revogar com a sala aberta | 401 imediato |
| Link vencido com a sala aberta | 401 na sala, na reprodução e no download |
| Entrega vencida e reativada pelo painel | retenção exibida; link antigo continua inválido |
| Painel e sala em 375 px | sem rolagem lateral |
| Sair por outra aba com link e PIN na tela | diálogo fechado, campos limpos, painel bloqueado nas duas |
| Mudar de tela durante a exclusão de uma entrega | **voltava para a lista**; corrigido nesta versão |
| Segundo original no mesmo filme | **recusado com mensagem enganosa**; corrigido nesta versão |

O seletor nativo de "Salvar como" do ZIP foi substituído por gravação em memória. O vencimento foi antecipado no banco, só nas entregas fictícias.

### Conferência depois do PR #19 (`f17c7e8`)

| Verificação | Resultado |
| --- | --- |
| Verificação de qualidade 51080600024 e publicação 51080600197 | aprovadas |
| Arquivos publicados | 34 de 34 com hash idêntico ao commit |
| Login com Google sem o código do autenticador | API responde 403 |
| Login completo, criar e excluir entrega fictícia | aprovado |
| Arquivos fictícios | removidos do R2; cota de volta a 26.857.880 bytes |
| Worker, 2h30 de registros | nenhuma resposta 5xx |
| Tabelas da Stoski | todas com RLS; nenhuma acessível sem login |

**Não testado no ar:** o aviso de segundo original e a correção da exclusão lenta (só nos testes automáticos, com o mesmo código), celular físico e a janela nativa "Salvar como" do ZIP.

### Conferência da Cloudflare — 22/12/2026, 12:03 a 12:18

| Verificação | Resultado |
| --- | --- |
| Opções da zona, pela API da Cloudflare | Always Use HTTPS ligado; TLS mínimo 1.2; HSTS de 2.592.000 s, sem subdomínios nem preload |
| `http://` | 301 para `https://` (securityheaders.com) |
| TLS | 1.2 e 1.3 aceitos; 1.0 e 1.1 recusados; nota A+ (SSL Labs, dois servidores) |
| Certificado | válido até 14/03/2027, cadeia sem problemas |
| HSTS recebido | **1 ano**, sem subdomínios nem preload; diverge da opção da zona (`SECURITY.md`) |
| Site, painel com sessão aberta, `infotech-io.com.br`, `www` e `rass` | abrem normalmente |
| Release v1.0.1 | título e notas preenchidos; tag em `f17c7e8` |
| Entregas fictícias | as três com exclusão concluída às 11:17 e 12:17; cota em 26.857.880 bytes |
| Links ativos | nenhum; "Aniversário" preservada e revogada |

## Compatibilidade adicional, 22/12/2026

Páginas reais da versão 1.0.1, API e armazenamento simulados localmente, vídeos fictícios. Sem acesso à produção.

| Navegador | Casos |
| --- | --- |
| Google Chrome 159 (Linux) | 15/15: nove telas de 320 a 1920 px em retrato e paisagem, axe, teclado e ZIP gravado em disco |
| Firefox 162 (Linux) | 21/21: cinco telas, axe, teclado, PIN, vídeo H.264, download com SHA-256, revogação, vencimento e envio |
| WebKitGTK 2.52.6 | 20/20: os mesmos casos, sem conferir o arquivo baixado; é da família do Safari, **não é o Safari** |

ZIP no Chrome: SHA-256 idênticos após queda, rede desligada e sessão encerrada; com o disco cheio, mostra o aviso e deixa 0 byte; cancelado, não grava nada. Envio em Firefox e WebKit: 12 partes, retomada só das 8 que faltavam, três simultâneos, sessão expirada, cota cheia e cancelamento.

Avisos sem correção nesta versão: rótulos acessíveis que diferem do texto visível (regra `label-content-name-mismatch` do axe 4.14, gravidade baixa); no Firefox, filme curto já carregado pode tocar da memória após a revogação enquanto a página seguir aberta.

Não testado: Safari real, celular físico, janela "Salvar como" do sistema.

## Verificação final do HSTS — 24/12/2026

Somente leitura; nenhuma alteração na Cloudflare, Worker, banco, R2 ou código do site.

| Verificação | Resultado |
| --- | --- |
| Zona Cloudflare (API) | HSTS ligado: 2.592.000 s; subdomínios e preload desligados; Always Use HTTPS ligado; TLS mínimo 1.2; SSL Full; TLS 1.3 ligado |
| Regra de cabeçalho (API) | Ativa; condição exata do hostname da Stoski Films; `strict-transport-security: max-age=31536000` |
| HTTP página inicial (GET) | 301 para HTTPS |
| HTTPS página inicial (GET) | 200; `strict-transport-security: max-age=31536000` |
| HTTPS painel (GET) | 200; `strict-transport-security: max-age=31536000` |
| Subdomínios e preload | Ausentes do cabeçalho efetivo |

Decisão: manter HSTS por 365 dias para a Stoski Films, sem ampliar a política geral de 30 dias. Pendência encerrada; manter HTTPS operacional no hostname.

### Conferência independente — 24/12/2026, à tarde

GETs públicos sem login, pelo navegador. A configuração da Cloudflare não foi relida nesta conferência; vale a leitura da API registrada acima.

| Verificação | Resultado |
| --- | --- |
| HSTS em `/`, `/admin.html`, `/portfolio.html`, `/delivery/index.html`, `/delivery/admin.html`, CSS, JS e página 404 | `max-age=31536000`, valor único |
| HSTS na API (`/api/delivery/v1/session` e `/admin/events`, 401 sem sessão) | `max-age=31536000`, valor único |
| Demais cabeçalhos, nas mesmas rotas | `nosniff`, `SAMEORIGIN`, `strict-origin-when-cross-origin` e `permissions-policy` presentes |
| `/SECURITY.md` no site | 404: documentos internos não são publicados |
| Arquivos publicados comparados com a `main` (`911b4c7`) | 8 de 8 com hash idêntico (amostra) |
| `delivery/tests/hsts.mjs` | aceita a política e recusa sete variações: ausente, duplicado igual ou diferente, 1 mês, zero, com subdomínios e com preload |
