# Stoski Films 1.0.1

Correções de segurança de tela e de confiabilidade no painel e na Sala de Cinema. Worker (`7e1bfad6`) e banco são os mesmos da 1.0.0.

**Painel**
- Sair em uma aba protege as demais: diálogos com link e PIN fecham e os envios pausam.
- Dados e links de uma entrega não aparecem mais na tela de outra.
- Cancelar ou descartar um envio só some da lista com a confirmação do servidor; um arquivo já pronto é preservado.
- A reserva de espaço conta cada envio uma única vez.
- Aviso antes do envio quando o filme já tem original ou versão web.
- Uma exclusão demorada não tira a pessoa da tela atual.

**Sala de Cinema**
- Após uma queda de conexão, a sala reabre sem pedir o PIN de novo.
- Uma versão em processamento não esconde a que já está pronta.

**Validação:** 59/59 testes de navegador, teste obrigatório aprovado na `main` e homologação em produção com entregas fictícias. Detalhes em `TEST_RESULTS.md`.

**Limites conhecidos:** cada filme aceita um original e uma versão web; o ZIP completo exige Chrome ou Edge no computador; arquivos excluídos definitivamente não têm recuperação.

**Voltar atrás:** restaurar por PR a pasta `delivery` da `v1.0.0` (ver `docs/PUBLICACAO.md`). Worker e banco não precisam de reversão.

PRs: #18 e #19.
