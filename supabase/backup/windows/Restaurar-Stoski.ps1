# Abre e confere um backup. Com -HostTeste, restaura num banco ISOLADO. Nunca restaura no projeto de producao.
#   powershell -ExecutionPolicy Bypass -File .\Restaurar-Stoski.ps1 -Arquivo C:\...\stoski-2026-12-27_060000.7z
param([Parameter(Mandatory = $true)][string]$Arquivo, [string]$Saida = (Join-Path ([IO.Path]::GetTempPath()) ('stoski-restaura-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))),
  [string]$HostTeste, [int]$PortaTeste = 5432, [string]$UsuarioTeste = 'postgres', [string]$BancoTeste = 'stoski_teste', [Security.SecureString]$Senha)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'Comum.psm1') -Force
$zip = Find-Programa '7z'; $pgRestore = Find-Programa 'pg_restore'; $psql = Find-Programa 'psql'
$soma = "$Arquivo.sha256"
if (Test-Path -LiteralPath $soma) { if ((Get-Content -LiteralPath $soma -Raw).Split(' ')[0] -ne (Get-FileHash -LiteralPath $Arquivo -Algorithm SHA256).Hash) { throw 'O arquivo esta corrompido: SHA-256 diferente.' }; Write-Host 'SHA-256 do arquivo: ok' }
if (-not $Senha) { $Senha = Read-Host 'Senha dos backups' -AsSecureString }
New-Item -ItemType Directory -Force -Path $Saida | Out-Null
Protect-Pasta $Saida
Invoke-Programa $zip @('x', '-y', "-p$(ConvertFrom-Segura $Senha)", "-o$Saida", $Arquivo) 'Abertura (confira a senha)' | Out-Null
$ruins = 0
foreach ($l in Get-Content -LiteralPath (Join-Path $Saida 'SHA256.txt')) { $h, $f = $l -split '  ', 2; if ($h -ne (Get-FileHash -LiteralPath (Join-Path $Saida $f) -Algorithm SHA256).Hash) { $ruins++; Write-Host "DIFERENTE: $f" } }
if ($ruins) { throw "$ruins arquivos com problema." }
Write-Host 'Conteudo conferido: ok'
Get-Content -LiteralPath (Join-Path $Saida 'contagens.json') | Write-Host
if ($HostTeste) {
  if ($HostTeste -match 'supabase|yncspxfsvlqdnodlsosb' -or $UsuarioTeste -match 'yncspxfsvlqdnodlsosb') { throw 'Este script so restaura em banco isolado, nunca no Supabase.' }
  $con = @('-h', $HostTeste, '-p', [string]$PortaTeste, '-U', $UsuarioTeste, '-d', $BancoTeste)
  $existe = Invoke-Programa $psql ($con + @('-X', '-A', '-t', '-c', "select to_regclass('public.stoski_delivery_events') is not null")) 'Conferencia do banco de teste'
  if (($existe | Out-String).Trim() -ne 'f') { throw 'O banco de teste ja tem dados da Stoski. Crie um banco vazio.' }
  Invoke-Programa $psql ($con + @('-X', '-q', '-c', 'create schema if not exists private')) 'Preparo' | Out-Null
  # Regras que dependem de funcoes e usuarios do Supabase nao entram: o objetivo e provar que os dados voltam.
  Invoke-Programa $pgRestore ($con + @('--no-owner', '--no-privileges', '--section=pre-data', '--section=data', '--exit-on-error', (Join-Path $Saida 'banco.dump'))) 'Restauracao' | Out-Null
  $volta = Invoke-Programa $psql ($con + @('-X', '-A', '-t', '-c', "select json_build_object('entregas',(select count(*) from public.stoski_delivery_events),'arquivos',(select count(*) from public.stoski_delivery_files),'links',(select count(*) from public.stoski_delivery_links),'clientes',(select count(*) from public.stoski_delivery_clients))")) 'Contagem'
  if (($volta | Out-String).Trim() -ne (Get-Content -LiteralPath (Join-Path $Saida 'contagens.json') -Raw).Trim()) { throw "Contagens diferentes: $volta" }
  Write-Host 'RESTAURACAO DE TESTE APROVADA' -ForegroundColor Green
}
Write-Host "Arquivos abertos em: $Saida"
Write-Host 'Contem dados pessoais. Apague a pasta quando terminar.' -ForegroundColor Yellow
