# Política de Segurança

Este projeto mantém credenciais privadas e dados sensíveis fora do código público.

## Como relatar uma vulnerabilidade

Não publique senhas, tokens, dados pessoais ou instruções exploráveis em issues públicas. Use os canais oficiais da InfoTech.io para relatar o problema de forma privada.

## Regras do projeto

- Nunca versionar `.env`, certificados, chaves privadas ou service-role keys.
- O frontend pode conter somente a chave publicável do Supabase.
- Permissões do painel devem ser validadas por RLS e funções privadas no banco, não apenas pela interface.
- O painel administrativo usa `noindex` e não possui link visível no site público.
- Entradas do CMS devem ser escapadas ou aplicadas por APIs seguras do DOM.
- URLs executáveis como `javascript:` não devem ser aceitas pelo site.
- Uploads devem respeitar bucket, pasta, extensão, MIME e limite de tamanho.
- Vídeos grandes devem usar provedores de streaming incorporados; o site não deve pré-carregar mídia pesada.
- O último proprietário autenticado do painel não pode ser removido ou desativado.
- O histórico do CMS mantém as 100 revisões mais recentes para evitar crescimento sem limite.
- Alterações devem passar pela workflow `Project quality check` antes da entrega.

## Hospedagem

GitHub Pages não aplica o arquivo `_headers` como header HTTP. Por isso o projeto também usa CSP por meta tag nos HTMLs. O `_headers` é mantido para uma futura hospedagem compatível com esse formato.

## Cloudflare: HTTPS, TLS e HSTS

Conferido em 22/12/2026. Só `stoski-films.infotech-io.com.br` passa pelo proxy da Cloudflare. O domínio principal, `www` e `rass` usam apenas o DNS e não são afetados por estas opções.

| Opção (zona `infotech-io.com.br`) | Antes | Atual, desde 22/12/2026 |
| --- | --- | --- |
| Always Use HTTPS | desligado | ligado |
| Minimum TLS Version | 1.0 | 1.2 |
| HSTS, opção da zona | desligado | ligado, 1 mês (2.592.000 s), sem subdomínios, sem preload, sem no-sniff |

Aplicado pelo Lucas no painel da Cloudflare e conferido pela API da Cloudflare e por verificadores externos (`TEST_RESULTS.md`).

**Política efetiva da Stoski Films: 1 ano (31.536.000 s).** A verificação final de 24/12/2026 confirmou por leitura da API da Cloudflare a regra ativa **"Set baseline security headers for the Stoski Films host"**, em Rules > Transform Rules > Modify Response Header. A condição é `http.host eq "stoski-films.infotech-io.com.br"`; a operação `set` define `strict-transport-security: max-age=31536000`, sem `includeSubDomains` nem `preload`. A regra específica prevalece intencionalmente sobre o prazo geral de 1 mês. A API do Worker já havia sido verificada com o mesmo prazo em 22/12. O teste HTTP de 24/12 confirmou redirecionamento 301 para HTTPS e respostas 200 na página inicial e no painel, ambas com o cabeçalho esperado. **Decisão de encerramento: manter a proteção de 1 ano específica da Stoski Films e os 30 dias da zona.** Não alterar as configurações globais, não habilitar subdomínios nem preload e manter HTTPS funcional neste hostname. A diferença entre os prazos é deliberada, não uma falha pendente. Nenhuma configuração em produção foi modificada nesta verificação.

**Regressão:** `node delivery/tests/hsts.mjs --producao` confere site, painel, sala, 404 e API: um único cabeçalho HSTS, com o valor exato, e o 301 de `http://`. Roda toda segunda-feira e sob demanda pelo workflow `HSTS em produção`. Se falhar, conferir primeiro a regra de cabeçalhos na Cloudflare. O `_headers`, sem efeito no GitHub Pages, deixou de trazer `includeSubDomains`, que contrariava esta política.

SSL/TLS `Full`, TLS 1.3 e Automatic HTTPS Rewrites já estavam ligados e não mudam.

**Onde alterar:** SSL/TLS > Edge Certificates, uma opção por vez, abrindo o site e o painel depois de cada uma.

**Voltar atrás:** devolver a opção ao valor de "Antes". Always Use HTTPS e TLS voltam em minutos. No HSTS, primeiro definir o prazo como 0 mantendo-o ligado (na opção da zona, na regra de cabeçalhos e no Worker), para os navegadores esquecerem a regra; só depois desligar. Enquanto a regra estiver na memória do navegador, o endereço precisa continuar funcionando em HTTPS.

**Futuros subdomínios:** as três opções são da zona inteira. Qualquer subdomínio que passe a usar o proxy (nuvem laranja) herda todas e precisa funcionar em HTTPS com TLS 1.2 ou superior. Antes de ligar o proxy em um sistema, testar o HTTPS dele. Não ligar "include subdomains" nem preload: isso atingiria também os sistemas que hoje só usam o DNS.

**Certificado:** Let's Encrypt, válido até 14/03/2027, renovado pela Cloudflare.
