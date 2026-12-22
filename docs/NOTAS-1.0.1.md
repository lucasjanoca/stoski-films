# Stoski Films 1.0.1

Correções de segurança de tela e de confiabilidade no painel e na Sala de Cinema. Não há funcionalidade nova, mudança no banco ou no Worker.

- **Sessão:** sair em uma aba protege as demais, inclusive link e PIN que estivessem na tela.
- **Entregas:** ao trocar de tela, nada de uma entrega aparece em outra.
- **Envios:** cancelamento e descarte confirmados pelo servidor, arquivo pronto preservado e aviso quando o filme já tem original ou versão web.
- **Sala de Cinema:** nova tentativa após queda de conexão, sem repetir o PIN.

Homologada em produção com entregas fictícias (`TEST_RESULTS.md`).

**Voltar atrás:** reverter na `main` os merges posteriores à tag `v1.0.0` que alteram `delivery/` e publicar por PR. Worker e banco não precisam de reversão.

**Pendente por decisão do Lucas:** instalação do backup, novos prazos para dados pessoais, teste acompanhado e contrato.
