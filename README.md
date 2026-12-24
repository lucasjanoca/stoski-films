# Stoski Films

Site oficial e entregas privadas de vídeo de Henrique Stoski (Stoski Films), desenvolvidos pela InfoTech.io. Versão atual: **1.0.1** (`CHANGELOG.md`).

## Arquitetura

| Parte | Onde | Função |
| --- | --- | --- |
| Site e painel | GitHub Pages, publicado a cada push na `main` | páginas públicas, `/admin.html` e a sala privada em `/delivery/` |
| API de entregas | Cloudflare Worker `stoski-films-delivery`, rota `/api/delivery/v1/*`, cron no minuto 17 | links, PIN, sessões, envio, reprodução, download e exclusão automática |
| Vídeos | Cloudflare R2, bucket privado `stoski-films-privado` | só acessível pelo Worker ou por URL assinada de envio |
| Banco e login | Supabase InfoTech Identity, compartilhado com outros sistemas | Google + autenticador, conteúdo do site e registros das entregas |

O código do Worker fica fora deste repositório, que é público. DNS e HTTPS são da Cloudflare.

## Documentos

- `docs/MANUAL-HENRIQUE.md`: uso no dia a dia
- `docs/ROTEIRO-TESTE-HENRIQUE.md`: primeiro teste acompanhado e envio grande
- `docs/ACEITE-HENRIQUE.md`: treinamento, aceite e materiais que faltam
- `docs/RETENCAO.md`: prazo, 30 dias de retenção, exclusão definitiva, dados pessoais e reversão
- `docs/PUBLICACAO.md`: publicar e voltar atrás
- `SECURITY.md`: regras de segurança e configuração da Cloudflare
- `delivery/WORKER-DEPLOYMENT.md`: publicação do Worker
- `supabase/backup/windows/LEIA-ME.md` e `docs/BACKUP-STOSKI.md`: cópia semanal e recuperação
- `RELEASE_CHECKLIST.md`, `TEST_RESULTS.md`, `CHANGELOG.md`: liberação, testes e versões

## Manutenção

- Semanal e automática: cópia do banco no R2. Mensal: conferir se há cópia recente em `backup/v1/`, conferir a consulta de vigilância de `docs/RETENCAO.md`, os erros do Worker na Cloudflare e o uso do R2.
- Alteração no site: branch, PR com verificação verde e merge. Ao mudar um arquivo de `delivery/`, trocar o `?v=` de quem o carrega.
- Alteração no banco ou no Worker: homologação primeiro, depois banco → Worker → site.

## Produção atual

- Posicionamento 100% focado em vídeo.
- Identidade cinematográfica em preto, marfim e champagne/dourado.
- Quatro páginas reais: Início (`index.html`), Portfólio (`portfolio.html`), Serviços (`servicos.html`) e Contato (`contato.html`), com menus conectados e SEO individual.
- Apresentação do Henrique na Início, filtros por categoria no Portfólio, processo e dúvidas em Serviços, e formulário no Contato.
- O CMS Supabase continua como fonte única: editar trabalhos, showreel, serviços, apresentação e contato no painel atualiza as páginas relevantes.
- Portfólio administrável com capa, categoria, título, descrição e vídeo por projeto.
- Showreel principal administrável e oculto automaticamente enquanto nenhum vídeo estiver configurado.
- Fluxo recomendado de vídeo: YouTube como **Não listado**, incorporado no player do próprio site.
- Suporte adicional a Vimeo e arquivos MP4/WebM curtos.
- Player carrega o vídeo apenas após o clique, reduzindo peso inicial e consumo de dados.
- Configurador de orçamento por evento, com seleção de vários serviços e resumo do pacote. Solicita nome e detalhes do evento, sem pedir o telefone do cliente, e abre o WhatsApp profissional com a mensagem pronta.
- SEO técnico com metadados sociais, dados estruturados, canonical, sitemap, robots e manifest.
- Acessibilidade com skip link, foco visível, navegação por teclado, dialogs e retorno de foco.
- CSP aplicada também por meta tag para GitHub Pages; arquivo `_headers` mantido para hosts que suportam headers personalizados.
- Deploy automático por GitHub Pages.

## Painel administrativo

O painel fica em `/admin.html` e não é exibido no rodapé público.

O painel foi simplificado para o cliente: a Visão Geral exibe apenas o resumo de trabalhos, serviços e dúvidas, com atalhos para Portfólio, Vídeo em destaque, Serviços e Contato. A partir de novembro de 2026, a edição inclui busca rápida de trabalhos, cartões recolhíveis com capa, atalhos para visualizar as quatro páginas e recuperação de rascunho local por usuário.

Ele permite:
- adicionar, editar e reorganizar serviços e projetos com fotos e vídeos;
- atualizar o vídeo em destaque e testar seus links antes de salvar;
- editar apresentação, diferenciais, processo, perguntas e contatos;
- enviar imagens e vídeos curtos diretamente nas telas relevantes;
- mostrar ou esconder seções do site;
- localizar trabalhos por nome/categoria e abrir um cartão por vez;
- recuperar alterações não publicadas guardadas apenas neste navegador (rascunho local, sem publicação automática);
- visualizar a página pública correspondente à área editada (após salvar/publicar);
- evitar publicação enquanto uma mídia ainda está sendo enviada;
- impedir publicação de projetos sem nome ou categoria, mostrando o campo a corrigir;
- gerenciar administradores quando o usuário é proprietário.

As telas técnicas **Identidade & SEO**, **Início**, **Aparência** e **Histórico** não são oferecidas ao cliente. Exportar, importar e restaurar configuração também não aparecem na Visão Geral. As revisões anteriores continuam preservadas no banco para manutenção técnica, sem expor a restauração no painel.

O frontend usa somente a chave publicável do Supabase. Autorizações importantes são aplicadas por RLS no banco.

## Vídeos

Para produções grandes, use o YouTube Studio e configure o vídeo como **Não listado**. Depois copie o link para o campo de vídeo do projeto ou do showreel.

Isso evita armazenar arquivos grandes no Supabase e mantém o site leve. O upload direto ao Storage continua limitado aos formatos e tamanhos permitidos pelo projeto.

## Contatos públicos

- Instagram: @stoski_films
- WhatsApp: +55 15 99741-1289
- Região exibida: Cerquilho — SP e região

## Checklist de entrega ao Henrique

A versão publicada usa o Supabase para atualizar o conteúdo sem alterar o código. Antes de apresentar como entrega final:

- [ ] Conferir no celular e no computador os três vídeos do portfólio e se o YouTube permite incorporação.
- [ ] Substituir qualquer capa genérica e validar a foto de perfil original, com autorização de uso.
- [ ] Cadastrar o showreel principal no painel, se Henrique fornecer um vídeo de apresentação; enquanto estiver vazio, a seção permanece oculta.
- [ ] Abrir um orçamento de teste e confirmar que a conversa correta aparece no WhatsApp do Henrique, sem enviar mensagem indevidamente.
- [ ] Revisar textos, serviços, região atendida, Instagram e permissões de administrador com Henrique.
- [ ] Aprovar a revisão visual em telas pequenas e grandes.

O painel está em `/admin.html`; não coloque senhas nem chaves secretas no repositório.

## Qualidade

A workflow `Project quality check` valida arquivos obrigatórios, sintaxe JavaScript, estrutura HTML, acessibilidade básica, referências locais, CSS, manifest, sitemap, mídia, integração de vídeo, ausência de segredos e requisitos de segurança do CMS.

## Orientação rápida ao Henrique

1. Entre em `/admin.html` com sua conta autorizada.
2. Na **Visão geral**, escolha **Meus trabalhos**, **Vídeo principal**, **Serviços** ou **Contato**.
3. Em **Meus trabalhos**, use a busca, toque na capa do trabalho para abrir o editor ou clique em **Adicionar projeto**.
4. Preencha o nome e a categoria, selecione uma capa e cole o link do YouTube (recomendado como **Não listado**). Teste o vídeo.
5. Clique em **Salvar e publicar** para atualizar o site. **Ver página** abre o destino certo para conferir a publicação. A prévia pública mostra a versão publicada, não o rascunho.
6. Um rascunho não publicado pode ser recuperado no mesmo navegador pelo mesmo usuário enquanto a versão no servidor não mudar e por até sete dias. O rascunho local não equivale a um backup da nuvem.

**Segurança:** autenticação, usuários, permissões e RLS permanecem no Supabase existente. Evite salvar dados sensíveis nos campos de conteúdo do site.
