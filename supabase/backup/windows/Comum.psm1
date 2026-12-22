# Funcoes usadas pelos tres scripts. Nao contem senhas.
function Find-Programa([string]$Nome) {
  $c = Get-Command $Nome -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.Source }
  $locais = @()
  if ($env:ProgramFiles) { $locais = @((Join-Path $env:ProgramFiles "7-Zip\$Nome.exe")) + @(Get-ChildItem -Path (Join-Path $env:ProgramFiles "PostgreSQL\*\bin\$Nome.exe") -ErrorAction SilentlyContinue | Sort-Object { [int](($_.FullName -split '\\PostgreSQL\\')[1] -split '\\')[0] } -Descending | ForEach-Object { $_.FullName }) }
  $locais | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
function New-SenhaBackup {
  $letras = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'.ToCharArray()
  $r = [Security.Cryptography.RandomNumberGenerator]::Create(); $b = New-Object byte[] 1; $s = ''
  while ($s.Length -lt 28) { $r.GetBytes($b); if ($b[0] -lt 228) { $s += $letras[$b[0] % $letras.Length] } }
  $s
}
function ConvertFrom-Segura([Security.SecureString]$S) { (New-Object Net.NetworkCredential('', $S)).Password }
function Protect-Pasta([string]$Pasta) {
  if ($env:OS -ne 'Windows_NT') { return }
  & icacls.exe $Pasta /inheritance:r /grant:r "$($env:USERDOMAIN)\$($env:USERNAME):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Nao foi possivel proteger a pasta $Pasta" }
}
function Invoke-Programa([string]$Exe, [string[]]$Argumentos, [string]$Etapa) {
  $antes = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $saida = & $Exe @Argumentos 2>&1; $codigo = $LASTEXITCODE } finally { $ErrorActionPreference = $antes }
  if ($codigo -ne 0) { throw "$Etapa falhou (codigo $codigo): $(($saida | Select-Object -Last 3) -join ' ')" }
  $saida
}
Export-ModuleMember -Function *
