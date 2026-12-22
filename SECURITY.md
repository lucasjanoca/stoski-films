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

| Opção (zona `infotech-io.com.br`) | Antes | Autorizado | Aplicado em |
| --- | --- | --- | --- |
| Always Use HTTPS | desligado | ligado | pendente |
| Minimum TLS Version | 1.0 | 1.2 | pendente |
| HSTS | desligado (a API já envia 1 ano) | ligado, 1 mês, sem subdomínios, sem preload, sem no-sniff adicional | pendente |

SSL/TLS `Full`, TLS 1.3 e Automatic HTTPS Rewrites já estavam ligados e não mudam.

**Aplicar**, em SSL/TLS > Edge Certificates, uma opção por vez, abrindo o site, o painel e uma sala depois de cada uma.

**Voltar atrás:** devolver a opção ao valor de "Antes". Always Use HTTPS e TLS voltam em minutos. No HSTS, primeiro definir o prazo como 0 mantendo-o ligado, para os navegadores esquecerem a regra; só depois desligar. Enquanto a regra estiver na memória do navegador, o endereço precisa continuar funcionando em HTTPS.

**Futuros subdomínios:** as três opções são da zona inteira. Qualquer subdomínio que passe a usar o proxy (nuvem laranja) herda todas e precisa funcionar em HTTPS com TLS 1.2 ou superior. Antes de ligar o proxy em um sistema, testar o HTTPS dele. Não ligar "include subdomains" nem preload: isso atingiria também os sistemas que hoje só usam o DNS.

**Aumentar o prazo do HSTS** para 6 meses ou mais só depois de um mês sem problemas.
