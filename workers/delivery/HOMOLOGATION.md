# Histórico de homologação Stoski Delivery

Registro anterior à consolidação. A URL atual do Worker de homologação aponta ao InfoTech Identity, sem chave de serviço. Não execute o teste autenticado de storage nem instale chaves de produção nele. Consulte [o estado atual](RELEASE-CHECKLIST.md).

- API de homologação em `https://stoski-delivery-homolog.lucas-janoca.workers.dev/api/delivery/v1`.
- Projeto Supabase `Stoski Delivery Homolog`, referência `xfqotwrvhjqyarkfwhpf`, na organização Free do CMS. As três migrations foram aplicadas neste projeto.
- Bucket Standard `stoski-delivery-homolog` ligado ao Worker como `MEDIA`, sem domínio público. O CORS autoriza PUT da origem exata de homologação, expõe ETag e permite Content-MD5 e Content-Type. A regra padrão aborta uploads incompletos após sete dias. O bucket do site publicado segue separado.
- `PIN_PEPPER` foi provisionado como segredo do Worker. O Worker tem as variáveis públicas de homologação. Antes de habilitar o cron, verifique `SUPABASE_SERVICE_KEY` do projeto de homologação. Para a assinatura multipart, use `R2_ACCESS_KEY_ID` e `R2_SECRET_ACCESS_KEY` de uma credencial Object Read & Write restrita ao bucket de homologação. Insira os valores somente no gerenciador de segredos.
- O preview executa a API. Para sessões e galeria no navegador, publique os assets de teste no mesmo Worker ou faça proxy da API na mesma origem, preservando encaminhamento de Cookie, Set-Cookie, Authorization e Range. Hospedar as páginas da Claude em outro domínio e fazer fetch direto para workers.dev conflita com Origin e SameSite. As rotas acordadas e o contrato foram preservados. A build estática de preview usa a URL e a chave publicável do Supabase isolado.

## Verificação reproduzível

Execute `node workers/delivery/homolog-smoke.mjs` para testar negativas de acesso e cabeçalhos HTTP. Depois de instalar os segredos, configurar o cron e atribuir uma cota pequena, execute o mesmo script com `--storage` e `STOSKI_HOMOLOG_OWNER_TOKEN` de uma conta fictícia AAL2 no ambiente. O script limita o destino do PUT ao bucket isolado, usa poucos bytes e agenda a remoção apenas dos eventos que ele criou. O conteúdo é uma fixture binária com MIME de teste; a checagem de Range verifica os bytes e cabeçalhos, e a reprodução visual precisa de um MP4 sintético válido.

No Supabase hospedado, foram exercitados login, verificação TOTP, recusa de código incorreto, AAL1 negado e AAL2 aceito, remoção de fator autenticada e novo cadastro. A perda de acesso após remover o fator foi verificada com a sessão anterior. A recuperação de um autenticador realmente perdido, que depende do fluxo administrativo e do canal de recuperação, é uma verificação distinta. Foram testados RLS, bloqueio de autoatribuição de papel, isolamento de referências de filmes, proteção do último proprietário, PIN bloqueado, cota e prorrogação. Os testes transacionais foram revertidos ao terminar. Em duas chamadas paralelas reais, duas reservas de seis bytes concorreram por uma cota de dez. Houve uma reserva persistida de seis bytes e uma recusa PT413.

## Evidência hospedada

- O smoke HTTP retornou três negativas esperadas e confirmou CSP com `frame-ancestors 'none'`, X-Frame-Options, HSTS e Cache-Control. Mediana HTTP de 85 ms e máximo de 144 ms nesse teste.
- Na leitura da janela do Worker, o Analytics GraphQL registrou quatro requisições e zero erros de execução. Os campos brutos `cpuTimeP50` e `cpuTimeP99` foram 672 e 1602. Essa amostra cobre negativas de autorização. Não inclui streaming, carregamento do banco ou cron. Memória por isolate não estava disponível na medição.
- Escrevemos um objeto fictício de poucos bytes pela API autenticada de gerenciamento do R2, com leitura idêntica ao conteúdo enviado. O endereço S3 da mesma chave recusou o GET sem assinatura. Depois da exclusão autenticada do objeto de teste, a API de gerenciamento retornou 404. PUT multipart assinado, cancelamento, trânsito por Range e limpeza via cron continuam com validação hospedada pendente.

## Capacidade e ZIP64

Workers Free publica 100 mil requisições diárias, 10 ms de CPU por invocação e 128 MB por isolate. O tráfego Range compartilha a franquia de requisições. Tempo HTTP observado inclui rede e proxy e não prova orçamento de CPU ou memória. Antes de oferecer a capacidade comercial, meça CPU, erros, requisições, concorrência e comportamento do cron com o fluxo completo.

Na homologação original, o ZIP64 estava em `501 ARCHIVE_DISABLED`. Um stream ZIP64 sem compressão pode usar um descritor após cada entrada, mas fazer busca arbitrária com Range requer conhecer offsets, tamanhos e CRC32. O upload atual valida MD5 por parte e não produz um índice ZIP nem o CRC32 das entradas. Varrer os originais durante cada download ou retomada aumentaria CPU, leituras R2 e tempo, sem medição que sustente a franquia. Para entrega inicial, use os downloads individuais com Range. Uma versão futura pode calcular e validar CRC32 no envio e montar um índice virtual, sujeita a testes antes de habilitar.

## Estimativa de custos em 2027

| Serviço | Franquia e custo |
| --- | --- |
| R2 Standard armazenamento | 10 GB-mês gratuitos por conta. Para 1.000 GB cheios por um mês com a franquia disponível, USD 14,85 à tarifa de USD 0,015/GB-mês ou USD 18,32 à tarifa de USD 0,0185/GB-mês. Reajuste anunciado para 1º de janeiro de 2027 para novas assinaturas e 15 de março para as existentes. Sem sobra da franquia, USD 15,00 ou USD 18,50. |
| R2 Standard operações | 1 milhão Classe A e 10 milhões Classe B mensais gratuitos. Excedentes de USD 4,50 e USD 0,36 por milhão faturado, respectivamente. As unidades faturáveis são arredondadas para cima. São estimativas de operações separadas do armazenamento. Egress direto gratuito. |
| Workers Free | USD 0 dentro dos limites. Requests em excesso batem no limite do plano. Paid é alternativa somente com autorização, a partir de USD 5/mês pela tarifa publicada, com 10 milhões de requests e 30 milhões de ms de CPU incluídos. Excedentes publicados de USD 0,30 por milhão de requests e USD 0,02 por milhão de ms de CPU. |
| Supabase Free | USD 0 no projeto Free dentro da franquia publicada, incluindo até dois projetos Free e 500 MB de banco por projeto. Os filmes ficam no R2. Pro começa em USD 25/mês na tarifa publicada, caso um upgrade seja autorizado futuramente. |
| Site institucional | Fora deste custo incremental, conforme o acordo comercial existente. |

As tarifas de Workers e Supabase são as publicadas na consulta, sem garantia de que permaneçam iguais em 2027. As datas e tarifas do reajuste R2 foram anunciadas. Confirme o consumo agregado e impostos na fatura. [R2](https://developers.cloudflare.com/r2/pricing/) · [Workers](https://developers.cloudflare.com/workers/platform/pricing/) · [Supabase](https://supabase.com/pricing)
