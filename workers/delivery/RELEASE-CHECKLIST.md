# Liberação da área privada — checklist de produção (14/12/2026)

## Já confirmado
- Supabase isolado Stoski Delivery Homolog (xfqotwrvhjqyarkfwhpf) voltou a responder SQL: SELECT 1. As três migrations estão presentes; nove tabelas de entrega com RLS ativo, sem grants de tabela para anon/authenticated.
- ZIP público: dois filmes completos Big Buck Bunny e Sintel, WebM 720p, créditos CC BY 3.0, 293988387 bytes. Arquivo público separado dos clientes. Workflow de empacotamento aprovou duração, estrutura e CRC. Não extrai vídeo do YouTube.
- Não há contratação de plano nesta etapa.

## Próximas etapas necessárias
1. Homologação: em Supabase > Settings > API Keys, obter a chave secreta do projeto xfqotwrvhjqyarkfwhpf. Cadastrar apenas no Worker stoski-delivery-homolog, variável secreta SUPABASE_SERVICE_KEY. Não colocar chave de serviço em frontend, GitHub, logs ou chat.
2. Para uploads reais posteriores: emitir credencial R2 Object Read & Write restrita ao bucket stoski-delivery-homolog; cadastrar R2_ACCESS_KEY_ID e R2_SECRET_ACCESS_KEY como segredos. Não exigidos para o ZIP público, nem para preparar o fluxo de autenticação. Não enviar arquivos de 5–50 GB nesta etapa.
3. Montar assets de homologação com stage-assets.sh --preview e valores públicos do projeto isolado. Validar login administrativo com sessão AAL2 e papel existente; criar entrega fictícia, link com PIN, confirmar acesso, testar revogação, expiração e isolamento. Não reutilizar tokens de produção.
4. Produção: o CMS oficial usa outro projeto Supabase (yncspxfsvlqdnodlsosb, Sites De Clientes!). Confirmar migrations e papel do Henrique nesse ambiente sem modificar outros clientes. Preparar Worker de produção com segredos e bucket próprios. Preservar a autenticação existente e as URLs do site.
5. Configurar roteamento na mesma origem: /delivery/* e /api/delivery/v1/* no domínio oficial, mantendo demais rotas inalteradas. Verificar DNS e hospedagem antes de publicar. Não servir portal privado por uma API de outro domínio, nem liberar modo demo como autenticação real.
6. Repetir smoke autenticado e regressão no ambiente de destino, então liberar PR e deploy. O ZIP privado atual tem limite temporário de 1 MiB e 20 arquivos; ZIP grande fica fora da entrega inicial. Nenhum dado de clientes deve ir para GitHub Releases.

A demonstração é pública por design. O site privado ainda não está liberado. Não remover MFA, RLS, PIN ou checagens de sessão para forçar indicadores verdes.
