# Validação local de entregas

A branch `audit/codex-final-validation` partiu de `84cd0ad1ee88f5d736978ea590a5308595ab4ecb`. As novas suítes trabalham com mídia de laboratório e respostas fictícias. Não informe chaves, credenciais ou endereços de produção.

## Ambiente usado

Node 24, Playwright 1.66, Chrome com H.264 e axe-core 4.10.3. Mantenha as dependências, os resultados e os arquivos de teste fora da árvore pública. O navegador intercepta as requisições. Apenas o download do MP4 usa um servidor temporário em 127.0.0.1 com porta aleatória. O SDK e o backend são substituídos em `audit-browser.mjs`. Os testes de conexão do upload em `audit-transfer.mjs` injetam falhas na função que envia uma parte.

Use a pasta de mídia entregue com o relatório. Ela contém `curto.mp4` (640 × 360, 6 s), `medio.mp4` (mais de 123457 bytes), `multipart.mp4` (mais de 10 MiB) e `capa.webp`. O primeiro vídeo deve permitir busca até 4 s. Não inclua os arquivos no Git.

## Execução a partir da raiz da cópia local

Exemplo para PowerShell com as dependências já disponíveis. Ajuste as pastas locais. A opção AUDIT_ZIP grava o resultado somente em arquivo novo. Sem AUDIT_MEDIA, dois testes de Node são ignorados. Sem AUDIT_AXE, o teste de layout roda sem verificar acessibilidade.

```powershell
$env:NODE_PATH = 'C:\QA\node_modules'
$env:AUDIT_MEDIA = 'C:\QA\midia-local'
$env:AUDIT_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:AUDIT_AXE = "$env:NODE_PATH\axe-core\axe.min.js"
$env:AUDIT_OUT = 'C:\QA\rodada'
$env:AUDIT_ZIP = 'C:\QA\saida-nova.zip'
node --test delivery/tests/audit-transfer.mjs
node delivery/tests/audit-browser.mjs
```

Para uma regressão pontual, passe um ou mais grupos após o nome do script de navegador. Os grupos disponíveis são `bugs`, `extra`, `integration`, `media`, `public` e `matrix`. AUDIT_FILTER aceita uma expressão regular por nome e AUDIT_PAGES aceita uma lista separada por vírgulas para a matriz. Sem filtros, são 21 casos funcionais e 24 combinações de página e viewport. Os sete casos de Node incluem um relógio simulado para testar a inatividade do PUT.

Compare o ZIP com as fontes usando um leitor independente.

```python
import os, zipfile
from pathlib import Path
with zipfile.ZipFile(os.environ['AUDIT_ZIP']) as z:
    assert z.namelist() == ['001-curto.mp4', '002-medio.mp4']
    assert z.testzip() is None
    for f in z.infolist():
        assert f.extract_version == 45
        assert z.read(f) == (Path(os.environ['AUDIT_MEDIA']) / f.filename[4:]).read_bytes()
```

As suítes complementam os testes existentes. Elas não comprovam login real, CORS, R2, regras do banco ou velocidade de produção. Não passe essas variáveis a uma rotina de publicação.
