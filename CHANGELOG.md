# Histórico de versões

## Depois da 1.0.0

- Sala do cliente: filme com mais de um original passa a mostrar um botão para cada arquivo (antes, sem ZIP no navegador, só o último aparecia), e uma versão em processamento não esconde mais a que já está pronta.
- Painel: cancelar ou descartar um envio só some da lista quando o servidor confirma; em falha, dá para tentar de novo.
- Backup do Windows: só agenda se o primeiro backup der certo, instala apenas o cliente do PostgreSQL e mostra na tela as falhas da rotina. Teste automático em Windows (`supabase/tests/backup-windows.ps1`). Worker e banco não mudam.

## 1.0.0 — 22/12/2026 — versão comercial

| Parte | Em produção |
| --- | --- |
| Site e painel | commit `413597a` (PR #16), publicado em 22/12/2026 05:18 UTC |
| Worker `stoski-films-delivery` | versão `7e1bfad6-c7c3-4715-96c4-f137f330580a`, publicada em 22/12/2026 05:00 UTC |
| Banco (InfoTech Identity) | migração `20261222050000_stoski_delivery_retention_30_days` |

- Retenção de 30 dias após o vencimento, com reativação pelo painel e exclusão definitiva confirmada no R2.
- Painel com situação, datas, dias restantes e espaço de cada entrega.
- Upload: retomada completa de arquivos grandes, janela de 72 h, limite de inatividade por parte.
- ZIP64 local com retomada; contador de PIN zerado no acerto.
- Site deixa de publicar documentos internos; portfólio, acessibilidade e página 404 revisados.

Versões anteriores do Worker, para reversão: `c31eea47-7bf5-4703-8679-6a42d3ec9d93`.
