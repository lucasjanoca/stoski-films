# Backup semanal no Windows 11

Copia o banco da Stoski (sem os outros sistemas), funções, código público, Worker e o inventário do R2 para um arquivo `.7z` cifrado (AES-256). Roda aos domingos, 06:00.

**Não copia os vídeos.** Uma cópia permanente contrariaria a exclusão definitiva após os 30 dias. O Henrique guarda os originais.

**Também não copia as imagens enviadas pelo painel** para o portfólio (`stoski-media`, no Supabase Storage). Guarde os arquivos originais em uma pasta.

## Instalar (uma vez, cerca de 10 minutos)

1. Extraia a pasta em um lugar fixo, por exemplo `Documentos\Backup-Stoski`.
2. Tenha em mãos a **senha do banco** do projeto InfoTech Identity. Se não souber, não a redefina sem conferir: outros sistemas podem usá-la.
3. Opcional: token da Cloudflare **só de leitura** (`Workers Scripts: Read` e `Workers R2 Storage: Read`).
4. Dê dois cliques em `1-INSTALAR.cmd` e responda às perguntas.
5. Guarde no gerenciador de senhas a senha que o instalador mostrar. Sem ela, os backups não abrem em outro computador.

O instalador baixa só o que faltar (ferramentas de linha de comando do PostgreSQL e 7-Zip), faz o primeiro backup e, se ele der certo, cria a tarefa `Backup Stoski Films`. Se o PC estiver desligado no domingo, ela roda quando você entrar no Windows.

## Acompanhar

Em `Documentos\BackupsStoski`: `ULTIMO-RESULTADO.txt` mostra SUCESSO ou FALHA; `registro.log` tem os detalhes. Se a rotina de domingo falhar, o registro abre na tela. São mantidas as 12 cópias mais recentes; as anteriores só são apagadas depois de um backup bom. De tempos em tempos, copie a mais recente para outra mídia privada.

## Conferir ou restaurar

`powershell -ExecutionPolicy Bypass -File .\Restaurar-Stoski.ps1 -Arquivo "C:\...\stoski-AAAA-MM-DD_HHMMSS.7z"` confere a integridade e abre o conteúdo. Com `-HostTeste localhost`, também restaura num PostgreSQL local vazio (crie antes o banco `stoski_teste`) e compara as contagens. O script se recusa a restaurar no Supabase.

## Em caso de incidente

1. Não apague nem recrie nada. Anote horário e erro.
2. Confira a última cópia com `Restaurar-Stoski.ps1`.
3. Registro perdido no banco: comece pela homologação. Em produção, só inserir o que falta, nunca `pg_restore --clean`, porque o projeto é compartilhado.
4. Worker com problema: na Cloudflare, voltar à versão anterior. Se foi apagado, publicar o código da cópia seguindo `delivery/WORKER-DEPLOYMENT.md` e recadastrar os quatro segredos, que não ficam no backup.
5. Site: reverter o commit na `main`.
6. Vídeo apagado: não há recuperação pelo sistema; pedir o original ao Henrique e reenviar.

## Segurança

As senhas ficam em `config.clixml`, cifradas pelo Windows para o seu usuário neste PC, e as pastas são restritas a você. Durante alguns segundos, a senha do arquivo aparece na linha de comando do 7-Zip para programas do próprio computador. Não envie os backups ao GitHub, por e-mail ou por chat.
