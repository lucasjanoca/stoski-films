# Instala o backup semanal da Stoski Films. Execute uma vez, no PowerShell do seu usuario:
#   powershell -ExecutionPolicy Bypass -File .\Instalar-Backup.ps1
# As senhas ficam cifradas pelo Windows (DPAPI) e so abrem com o seu usuario, neste computador.
param([string]$Destino = (Join-Path $env:USERPROFILE 'Documents\BackupsStoski'), [switch]$SemAgendamento)
$ErrorActionPreference = 'Stop'
$projeto = 'yncspxfsvlqdnodlsosb'
Import-Module (Join-Path $PSScriptRoot 'Comum.psm1') -Force

Write-Host '1/5 Programas' -ForegroundColor Cyan
foreach ($p in @(@('pg_dump','PostgreSQL.PostgreSQL.17','PostgreSQL 17'), @('7z','7zip.7zip','7-Zip'))) {
  if (-not (Find-Programa $p[0])) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw "Instale $($p[2]) pelo site oficial e execute de novo." }
    Write-Host "Instalando $($p[2]) pelo winget..."
    $extra = @()
    # So as ferramentas de linha de comando: nao instala nem deixa rodando um servidor de banco neste computador.
    if ($p[0] -eq 'pg_dump') { $extra = @('--override', '--mode unattended --unattendedmodeui none --enable-components commandlinetools --disable-components server,pgAdmin,stackbuilder') }
    winget install --id $p[1] -e --source winget --accept-package-agreements --accept-source-agreements @extra
    if (-not (Find-Programa $p[0])) { throw "$($p[2]) nao foi encontrado depois da instalacao. Feche o PowerShell, abra de novo e repita." }
  }
}

Write-Host '2/5 Conexao com o banco' -ForegroundColor Cyan
Write-Host 'Supabase > InfoTech Identity > Connect > Session pooler: copie o "host" (termina em .pooler.supabase.com).'
$servidor = (Read-Host 'Host').Trim()
if ($servidor -notmatch '^[a-z0-9.-]+\.pooler\.supabase\.com$') { throw 'Host inesperado. Use o Session pooler do projeto InfoTech Identity.' }
$senhaBanco = Read-Host 'Senha do banco' -AsSecureString
if ($senhaBanco.Length -eq 0) { throw 'A senha do banco e obrigatoria.' }
$cert = (Read-Host 'Caminho do certificado CA do Supabase (Enter para pular)').Trim('" ')
if ($cert -and -not (Test-Path -LiteralPath $cert)) { throw 'Certificado nao encontrado.' }

Write-Host '3/5 Cloudflare (opcional)' -ForegroundColor Cyan
Write-Host 'Token SO DE LEITURA com "Workers Scripts: Read" e "Workers R2 Storage: Read". Enter para pular.'
$token = Read-Host 'Token' -AsSecureString
$conta = ''
if ($token.Length -eq 0) { $token = $null } else { $conta = (Read-Host 'Account ID da Cloudflare').Trim() }

Write-Host '4/5 Senha dos backups' -ForegroundColor Cyan
$chave = New-SenhaBackup
Write-Host 'GUARDE esta senha no seu gerenciador de senhas. Sem ela, os backups nao abrem em outro computador:'
Write-Host "   $chave" -ForegroundColor Yellow
if ((Read-Host 'Digite os 4 ultimos caracteres para confirmar que guardou') -cne $chave.Substring($chave.Length - 4)) { throw 'Nao confere. Nada foi instalado.' }

New-Item -ItemType Directory -Force -Path $Destino | Out-Null
Protect-Pasta $Destino
$cfg = [pscustomobject]@{
  Projeto = $projeto; Host = $servidor; Porta = 5432; Usuario = "postgres.$projeto"; Banco = 'postgres'; Certificado = $cert; Destino = $Destino
  SenhaBanco = $senhaBanco; Senha = (ConvertTo-SecureString $chave -AsPlainText -Force); Token = $token; Conta = $conta; Manter = 12
}
$cfg | Export-Clixml -LiteralPath (Join-Path $PSScriptRoot 'config.clixml')
Protect-Pasta $PSScriptRoot

Write-Host '5/5 Primeiro backup' -ForegroundColor Cyan
& (Join-Path $PSScriptRoot 'Backup-Stoski.ps1')
if ($LASTEXITCODE -ne 0) { throw 'O primeiro backup falhou; nada foi agendado. Corrija o erro mostrado acima (em geral, host ou senha) e execute de novo.' }

if (-not $SemAgendamento) {
  $acao = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $PSScriptRoot 'Backup-Stoski.ps1')`" -Agendado" -WorkingDirectory $PSScriptRoot
  $quando = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At 6am
  $opcoes = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 1) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  $quem = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName 'Backup Stoski Films' -Description 'Copia semanal cifrada do banco e das configuracoes' -Action $acao -Trigger $quando -Settings $opcoes -Principal $quem -Force | Out-Null
  Write-Host 'Agendado: domingo, 06:00. Se o PC estiver desligado, roda quando voce entrar no Windows.' -ForegroundColor Green
}
