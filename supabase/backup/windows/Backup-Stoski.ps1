# Copia semanal da Stoski Films: banco, funcoes, codigo publicado, Worker e inventario do R2.
# NAO copia os videos: isso contrariaria a exclusao definitiva apos os 30 dias. O Henrique guarda os originais.
param([string]$Config = (Join-Path $PSScriptRoot 'config.clixml'), [switch]$Agendado)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Import-Module (Join-Path $PSScriptRoot 'Comum.psm1') -Force
try { $cfg = Import-Clixml -LiteralPath $Config }
catch { # sem configuracao nao ha pasta de destino: avisa ao lado do script
  $aviso = Join-Path $PSScriptRoot 'FALHA.txt'
  Set-Content -LiteralPath $aviso -Value "$(Get-Date -Format 'dd/MM/yyyy HH:mm') Backup da Stoski nao rodou: configuracao ausente ou de outro usuario. Execute 1-INSTALAR.cmd." -Encoding UTF8
  Write-Host (Get-Content -LiteralPath $aviso)
  if ($Agendado) { Start-Process notepad.exe -ArgumentList "`"$aviso`"" }
  exit 1
}
$hora = Get-Date
$nome = 'stoski-' + $hora.ToString('yyyy-MM-dd_HHmmss')
$registro = Join-Path $cfg.Destino 'registro.log'
$obra = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString('N'))
$avisos = @()
function Log([string]$Texto) { $l = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $Texto; Add-Content -LiteralPath $registro -Value $l -Encoding UTF8; Write-Host $l }
# Dados das entregas, conteudo do site e administradores. Sessoes e contadores temporarios ficam de fora.
$tabelas = 'private.stoski_security','public.stoski_admins','public.stoski_revisions','public.stoski_site_config','public.stoski_delivery_audit','public.stoski_delivery_clients',
  'public.stoski_delivery_events','public.stoski_delivery_files','public.stoski_delivery_films','public.stoski_delivery_links','public.stoski_delivery_quota'
$soEstrutura = 'public.stoski_delivery_sessions','public.stoski_delivery_rate'
try {
  $pgDump = Find-Programa 'pg_dump'; $psql = Find-Programa 'psql'; $pgRestore = Find-Programa 'pg_restore'; $zip = Find-Programa '7z'
  if (-not $pgDump -or -not $psql -or -not $pgRestore -or -not $zip) { throw 'Falta pg_dump, psql, pg_restore ou 7-Zip.' }
  New-Item -ItemType Directory -Force -Path $obra | Out-Null
  Protect-Pasta $obra
  Log "INICIO $nome"

  $env:PGPASSWORD = ConvertFrom-Segura $cfg.SenhaBanco
  $env:PGCONNECT_TIMEOUT = '20'
  if ($cfg.Certificado) { $env:PGSSLMODE = 'verify-full'; $env:PGSSLROOTCERT = $cfg.Certificado } elseif ($cfg.Host -match 'supabase') { $env:PGSSLMODE = 'require' }
  $conexao = @('-h', $cfg.Host, '-p', [string]$cfg.Porta, '-U', $cfg.Usuario, '-d', $cfg.Banco)
  $dump = Join-Path $obra 'banco.dump'
  $alvo = @(); foreach ($t in $tabelas + $soEstrutura) { $alvo += @('-t', $t) }; foreach ($t in $soEstrutura) { $alvo += "--exclude-table-data=$t" }
  Invoke-Programa $pgDump ($conexao + @('-Fc', '--no-owner', '-f', $dump) + $alvo) 'Copia do banco' | Out-Null
  $indice = Invoke-Programa $pgRestore @('--list', $dump) 'Leitura da copia'
  $comDados = @($indice | Where-Object { $_ -match 'TABLE DATA' }).Count
  if ($comDados -ne $tabelas.Count) { throw "Copia incompleta: $comDados de $($tabelas.Count) tabelas." }
  $consulta = { param($sql, $arquivo) Invoke-Programa $psql ($conexao + @('-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', $sql, '-o', (Join-Path $obra $arquivo))) "Consulta $arquivo" | Out-Null }
  & $consulta "select pg_get_functiondef(p.oid)||';' from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.proname like '%stoski%' order by 1" 'funcoes.sql'
  & $consulta "copy (select e.id entrega, f.object_key chave, f.name arquivo, f.bytes, f.state situacao, e.expires_at vencimento from public.stoski_delivery_files f join public.stoski_delivery_events e on e.id=f.event_id order by 1,2) to stdout with csv header" 'inventario-r2-pelo-banco.csv'
  & $consulta "select json_build_object('entregas',(select count(*) from public.stoski_delivery_events),'arquivos',(select count(*) from public.stoski_delivery_files),'links',(select count(*) from public.stoski_delivery_links),'clientes',(select count(*) from public.stoski_delivery_clients))" 'contagens.json'

  try { Invoke-WebRequest -UseBasicParsing -Uri 'https://codeload.github.com/lucasjanoca/stoski-films/zip/refs/heads/main' -OutFile (Join-Path $obra 'repositorio-main.zip') -TimeoutSec 120 }
  catch { $avisos += 'repositorio do GitHub nao baixado' }

  $fixo = Join-Path $PSScriptRoot 'worker'
  if (Test-Path -LiteralPath $fixo) { Copy-Item -LiteralPath $fixo -Destination (Join-Path $obra 'worker-versao-guardada') -Recurse }
  if ($cfg.Conta -and $cfg.Token) {
    $cab = @{ Authorization = 'Bearer ' + (ConvertFrom-Segura $cfg.Token) }; $api = "https://api.cloudflare.com/client/v4/accounts/$($cfg.Conta)"
    try {
      Invoke-WebRequest -UseBasicParsing -Headers $cab -Uri "$api/workers/scripts/stoski-films-delivery/content/v2" -OutFile (Join-Path $obra 'worker-publicado.txt') -TimeoutSec 60
      foreach ($i in @(@('settings','worker-configuracao.json'), @('schedules','worker-agendamento.json'))) { Invoke-WebRequest -UseBasicParsing -Headers $cab -Uri "$api/workers/scripts/stoski-films-delivery/$($i[0])" -OutFile (Join-Path $obra $i[1]) -TimeoutSec 60 }
      $linhas = @(); $cursor = ''
      do {
        $u = "$api/r2/buckets/stoski-films-privado/objects?per_page=1000"; if ($cursor) { $u += '&cursor=' + [Uri]::EscapeDataString($cursor) }
        $r = Invoke-RestMethod -Headers $cab -Uri $u -TimeoutSec 60; $linhas += @($r.result | Select-Object key, size, etag, last_modified)
        $cursor = ''; if ($r.result_info -and $r.result_info.is_truncated) { $cursor = $r.result_info.cursor }
      } while ($cursor)
      $linhas | Export-Csv -LiteralPath (Join-Path $obra 'inventario-r2.csv') -NoTypeInformation -Encoding UTF8
    } catch { $avisos += 'Cloudflare nao consultada: confira o token' }
  } else { $avisos += 'sem token da Cloudflare: Worker pela versao guardada e inventario pelo banco' }

  Get-ChildItem -LiteralPath $obra -Recurse -File | ForEach-Object { (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash + '  ' + $_.FullName.Substring($obra.Length + 1) } | Set-Content -LiteralPath (Join-Path $obra 'SHA256.txt') -Encoding UTF8
  $chave = ConvertFrom-Segura $cfg.Senha
  $parcial = Join-Path $cfg.Destino "$nome.parcial"; $final = Join-Path $cfg.Destino "$nome.7z"
  Push-Location $obra
  try { Invoke-Programa $zip @('a', '-t7z', '-mhe=on', '-mx=5', "-p$chave", $parcial, '.') 'Compactacao' | Out-Null } finally { Pop-Location }
  Invoke-Programa $zip @('t', "-p$chave", $parcial) 'Teste do arquivo' | Out-Null
  Move-Item -LiteralPath $parcial -Destination $final
  (Get-FileHash -LiteralPath $final -Algorithm SHA256).Hash + "  $nome.7z" | Set-Content -LiteralPath "$final.sha256" -Encoding ASCII

  # Guarda as 12 copias mais recentes, para nao manter dados pessoais indefinidamente. So depois de um backup bom.
  Get-ChildItem -LiteralPath $cfg.Destino -File | Where-Object { $_.Name -match '^stoski-\d{4}-\d\d-\d\d_\d{6}\.7z$' } | Sort-Object Name -Descending | Select-Object -Skip ([Math]::Max(4, $cfg.Manter)) |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName; Remove-Item -LiteralPath ($_.FullName + '.sha256') -ErrorAction SilentlyContinue }
  foreach ($a in $avisos) { Log "AVISO $a" }
  Log ("SUCESSO {0}.7z ({1:N0} KB)" -f $nome, ((Get-Item -LiteralPath $final).Length / 1KB))
  Set-Content -LiteralPath (Join-Path $cfg.Destino 'ULTIMO-RESULTADO.txt') -Value "SUCESSO em $($hora.ToString('dd/MM/yyyy HH:mm')): $nome.7z" -Encoding UTF8
  $global:LASTEXITCODE = 0
}
catch {
  Log "FALHA $($_.Exception.Message)"
  Set-Content -LiteralPath (Join-Path $cfg.Destino 'ULTIMO-RESULTADO.txt') -Value "FALHA em $($hora.ToString('dd/MM/yyyy HH:mm')). Veja registro.log" -Encoding UTF8
  # Falha no agendamento abre o registro na tela, para nao passar despercebida.
  if ($Agendado) { try { Start-Process notepad.exe -ArgumentList "`"$registro`"" } catch { Write-Host 'Aviso na tela indisponivel.' } }
  Get-ChildItem -LiteralPath $cfg.Destino -Filter '*.parcial' -ErrorAction SilentlyContinue | Remove-Item -ErrorAction SilentlyContinue
  exit 1
}
finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $obra) { Remove-Item -LiteralPath $obra -Recurse -Force }
}
