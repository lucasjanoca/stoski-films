# Stoski Films — rotina de backup e recuperação

**Escopo:** somente as 13 tabelas Stoski Films do projeto compartilhado InfoTech Identity (PostgreSQL 17), sem exportar tabelas dos outros sistemas. Não é um backup completo do projeto Supabase: funções, extensões, outras dependências, usuários do Auth e configurações precisam de procedimento de reconstrução separado. O R2 guarda os vídeos, que não entram no backup; Henrique deve manter os originais.

> **Caminho recomendado no Windows:** o instalador de `supabase/backup/windows/`, que já agenda a cópia semanal. O roteiro abaixo, com GnuPG, continua válido como alternativa.

## O que cada cópia cobre

**Desde 24/12/2026 há uma cópia automática semanal na nuvem.** O Worker lê o banco e grava `backup/v1/stoski-<segunda-feira>.json.gz` no bucket privado do R2. O nome é sempre a segunda-feira da semana (UTC).

- Roda junto da rotina do minuto 17. Se a cópia da semana ainda não existe, cria; se falhar, tenta na hora seguinte e o cron aparece com erro.
- Guarda as 12 mais recentes. Os arquivos não têm rota no site: só quem entra na conta da Cloudflare consegue baixar.
- Contém nomes e e-mails de clientes. Um dado apagado do sistema continua nas cópias por até cerca de 12 semanas.
- Fica na mesma conta dos vídeos: não protege contra a perda da conta da Cloudflare. O kit do Windows, abaixo, é opcional e cobre esse caso.
- Não inclui sessões, contadores de tentativas, vídeos, imagens do portfólio, usuários do Auth nem `private.stoski_security` (uma linha: MFA obrigatório ligado).

**Restaurar:** baixar o arquivo em Cloudflare > R2 > `stoski-films-privado` > `backup/v1/` e executar `node supabase/backup/restaurar-nuvem.mjs copia.json.gz > restaurar.sql`. O SQL só insere o que falta. Testar em banco isolado; em produção, só com autorização, e conferir antes quais entregas já tinham sido excluídas.

| Item | Onde está a cópia | Se for perdido | Falta |
| --- | --- | --- | --- |
| Banco (10 tabelas com dados) | cópia semanal automática no R2 | `restaurar-nuvem.mjs`, conforme acima | nada |
| Vídeos das entregas | nenhuma, de propósito | sem recuperação pelo sistema; reenviar o original | Henrique confirmar que guarda os originais |
| Imagens do portfólio (`stoski-media`) | nenhuma | reenviar pelo painel | guardar os originais em uma pasta |
| Código do site | GitHub e uma cópia dentro do kit | publicar de novo pela `main` | nada |
| Código do Worker | versão `e5ae0b09` no kit entregue ao Lucas em 24/12/2026, pasta `worker/` (fora do repositório); no Google Drive há só a antiga `c31eea47` | publicar pelo roteiro `delivery/WORKER-DEPLOYMENT.md` | guardar o kit também em outra mídia |
| Configurações da Cloudflare e do Supabase | documentadas em `SECURITY.md` e no `wrangler.production.jsonc`; parte no kit, com o token | refazer à mão | nada automático |
| Segredos do Worker | nenhuma | gerar novos; trocar `PIN_PEPPER` invalida todos os PINs | nunca copiar para o repositório |

**Ordem de recuperação:** banco, Worker e segredos, site e, por último, reenvio dos vídeos. Antes de restaurar, conferir quais entregas já tinham sido excluídas, para não trazer de volta dados apagados.

Repetir uma restauração de teste em banco isolado a cada três meses.

## Frequência e armazenamento

- Uma cópia por semana e antes de mudanças em produção. Faça a primeira execução manual, sem uploads ou migrações em andamento.
- Guarde o backup criptografado em duas mídias privadas; a chave privada de recuperação deve ter cópia separada e protegida. Não envie arquivos para o GitHub, chat, e-mail ou pastas públicas.
- O instalador do Windows mantém as 12 cópias mais recentes, para não guardar dados pessoais indefinidamente. Ajuste com Lucas e Henrique conforme a necessidade. A exclusão automática de nome e e-mail dos clientes permanece desativada.

## Preparação única no computador de Lucas (Windows)

1. Instale Python, PostgreSQL CLI (pg_dump e pg_restore 17 ou mais recente) e GnuPG pelos distribuidores oficiais. Confirme com `py -3 --version`, `pg_dump --version`, `gpg --version`.
2. No projeto **InfoTech Identity**, abra **Connect** e selecione **Session pooler (porta 5432)**, ou conexão direta se disponível. Baixe o certificado CA na configuração SSL do Supabase. Não use a URL de Transaction pooler.
3. Coloque a senha do banco somente no arquivo protegido do PostgreSQL (no Windows, `%APPDATA%\postgresql\pgpass.conf`, ou via PGPASSFILE apontando para arquivo local privado). Use o formato host:porta:banco:usuário:senha. Restrinja as permissões da conta pessoal; nunca coloque a senha no repositório ou no script.
4. Crie ou importe sua própria chave OpenPGP de criptografia usando GnuPG/Kleopatra. Faça cópia protegida da chave privada, teste a recuperação e confirme a impressão digital completa. A máquina que executa o backup precisa apenas da chave pública confiável para criptografar.
5. Defina as variáveis de ambiente com os parâmetros da tela do Supabase (sem senha):

```powershell
# Substitua os exemplos pelos parâmetros exibidos em Connect.
$env:PGHOST = "<host do Session pooler>"
$env:PGUSER = "postgres.yncspxfsvlqdnodlsosb"
$env:PGSSLROOTCERT = "C:\Privado\supabase-ca.crt"
$env:STOSKI_BACKUP_DIR = "C:\Privado\BackupsStoski"
$env:STOSKI_BACKUP_RECIPIENT = "<impressão digital da chave GPG>"
py -3 supabase/backup/backup_stoski.py
```

A pasta de destino deve existir, estar protegida por permissões do Windows/BitLocker e ficar fora de qualquer repositório. O script valida o projeto, força TLS com validação do certificado e hostname, limita o pg_dump às tabelas Stoski e envia o dump diretamente ao GPG, sem cópia em claro no disco. Só considera concluído se pg_dump e criptografia terminarem com sucesso; grava arquivo .dump.gpg e SHA-256. **Não é necessário habilitar serviço pago.**

Após validar manualmente, agende semanalmente no Agendador de Tarefas do Windows, sob a mesma conta e com os mesmos parâmetros não secretos e arquivo de senhas protegido. Configure a chave pública confiável para criptografia não interativa e monitore o código de saída do processo. Não grave senha ou chave privada em arquivos de tarefa.

## Verificação e recuperação

- Compare o SHA-256 do arquivo criptografado com seu .sha256 (por exemplo, Get-FileHash no Windows). O hash detecta corrupção, mas não prova recuperabilidade.
- Em computador autorizado e armazenamento protegido, teste a descriptografia com a chave privada e valide o índice com pg_restore --list. Não compartilhe o dump descriptografado.
- Antes de restaurar, prepare um banco isolado compatível com o schema da Stoski, as dependências de Auth, funções e migrações necessárias. Os dumps selecionados por tabela não incluem todas as dependências. Valide totais, relacionamentos, permissões e restauração real em homologação, sem clientes reais em aplicações públicas.
- Não restaure sessões antigas nem links expirados como ativos. Não use pg_restore --clean na produção compartilhada. Uma restauração deve ser planejada e autorizada, com backup da situação atual.
- Como contingência manual já existente, `supabase/backup/export.sql` exporta as seis tabelas centrais de entregas e `restore.sql` recupera registros ausentes. O JSON contém dados pessoais e hashes: mantenha-o privado, criptografe e não inclua nos commits.

Documentação oficial: https://supabase.com/docs/guides/database/psql e https://supabase.com/docs/guides/platform/ssl-enforcement.

**Estado:** a ferramenta não executa agendamento por si só. A primeira execução real e teste de restauração dependem da senha do banco, certificado, chave de criptografia e pasta privada configurados pelo proprietário.
