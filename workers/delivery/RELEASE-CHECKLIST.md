# Liberação da área privada — checklist de produção (14/12/2026)

## Evidências verificadas
- A branch `codex/integracao-claude-free-20261214` contém integralmente o histórico da `feature/claude-free-acceleration-v2` (comparação GitHub: 16 commits à frente e zero atrás antes desta atualização). Preservar as melhorias e testes do Claude Free; não refazer o visual.
- No commit `814aca8c11ed43f6e3c1f1b6b988ad546ae68d8e`, os workflows Project quality check (49335667411), Security audit and regression (49335667292) e Delivery integration validation (49335667397) terminaram com sucesso. Testes de browser usam APIs simuladas; não equivalem a uma sessão real AAL2.
- InfoTech Identity (yncspxfsvlqdnodlsosb) respondeu SQL; 12 tabelas Stoski com RLS, incluindo nove de entrega, sem grants DML de tabela para anon/authenticated nessas nove tabelas. A consulta agregada encontrou dois administradores ativos vinculados ao Auth, zero com fator MFA verificado. O gateway Auth retornou HTTP 200 e REST sem sessão HTTP 401 na execução 49335667397.
- Cloudflare: os buckets `stoski-delivery-homolog` e `stoski-films-privado` existem, sem acesso r2.dev e sem domínio personalizado público. CORS do bucket de homologação já restrito ao host de preview.
- CORS do bucket de produção configurado e relido: origem exclusiva `https://stoski-films.infotech-io.com.br`, método PUT, cabeçalhos Content-MD5 e Content-Type, exposição de ETag, cache de 300 s. Acesso público continua desativado. Isso não substitui teste de upload assinado.
- O Worker `stoski-delivery-homolog` tem binding MEDIA para o bucket de homologação, PIN_PEPPER como segredo e URL atualmente apontada ao InfoTech Identity. Não tem SUPABASE_SERVICE_KEY, R2_ACCESS_KEY_ID nem R2_SECRET_ACCESS_KEY. Não instalar segredo de produção nesse Worker de demonstração. Não foi encontrado Worker de produção Stoski na conta consultada.
- ZIP público demonstrativo validado em CI, separado dos dados privados. O ZIP privado continua limitado temporariamente a 1 MiB/20 arquivos; ZIP64 e uploads de 5–50 GB não foram liberados ou comprovados remotamente.

## Bloqueios para lançamento
1. Cadastrar e validar o TOTP dos dois administradores reais no InfoTech Identity por meio de suas próprias sessões. Não criar fatores fictícios, remover MFA ou bloquear o CMS existente antes do teste de acesso e recuperação.
2. Preparar Worker de produção próprio, com assets do portal e binding MEDIA para o bucket de produção. Configurar chaves de serviço do InfoTech Identity e credenciais S3 restritas ao bucket diretamente no armazenamento de segredos do Worker; nunca no navegador, GitHub ou chat. Não misturar recursos de homologação e produção.
3. Confirmar os requisitos de segurança registrados em SECURITY-AUDIT-20261214.md, inclusive cabeçalhos HTTP no host final e sessão administrativa. Preservar demais clientes do banco compartilhado. Não habilitar grants públicos para contornar a autorização.
4. Configurar roteamento na mesma origem para /delivery/* e /api/delivery/v1/* sem alterar páginas públicas. Validar primeiro em ambiente controlado: sessão AAL2, criação de entrega sintética, link/PIN, isolamento, reprodução/Range, download individual/ZIP, revogação, expiração e upload multipart assinado. Não usar vídeos reais nem liberar dados de clientes sem esses testes.
5. Confirmar limites e funcionamento de ZIP privado e arquivos grandes de acordo com escopo aprovado; não confundir ZIP público com ZIP de clientes. Não contratar planos ou gerar custos adicionais sem aprovação.
6. Após evidências, finalizar PR #9 com o código do Claude Free integrado, resolver o destino do PR #7 (não mesclar sobreposição conflitante), publicar e repetir smoke. Não excluir Stoski Delivery Homolog antes de comprovar a ausência de dependências e obter autorização específica.

**Estado:** design congelado; integração em draft, portal privado ainda não liberado. O domínio oficial e o site público foram preservados.
