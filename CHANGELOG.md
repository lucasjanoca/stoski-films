# Histórico de versões

## Depois da 1.0.1 — 24/12/2026

- Serviços: a numeração segue a ordem exibida em cada categoria. Antes saía 03, 05, 04, 06.
- Cópia semanal automática do banco no R2, com as 12 últimas guardadas e restauração testada. Worker `e5ae0b09`.
- HSTS conferido e com verificação semanal; regra antiga `filmes-90-dias` removida do R2.

## 1.0.1 — 22/12/2026

Só o site e o painel mudam. Worker `7e1bfad6-c7c3-4715-96c4-f137f330580a` e banco são os mesmos da 1.0.0.

- Painel: um segundo original (ou versão web) no mesmo filme é barrado antes do envio, com orientação. Antes, o servidor recusava com uma mensagem sobre "outra pessoa".
- Painel: ao sair em uma aba, as outras fecham os diálogos com link e PIN e pausam os envios.
- Painel: respostas atrasadas de uma entrega não aparecem mais na tela de outra.
- Painel: cancelar ou descartar um envio só some da lista com a confirmação do servidor; se o arquivo já estava pronto, ele é preservado.
- Painel: uma exclusão que demora a responder não tira a pessoa da tela para onde ela já foi.
- Painel: a reserva de espaço conta cada envio uma única vez.
- Sala: queda logo após o PIN permite tentar de novo sem repetir o PIN; ao sair da sala, confirmações e ZIP são encerrados.
- Sala: uma versão em processamento não esconde a pronta, e vários originais no mesmo filme teriam um botão cada (o banco hoje aceita um por filme).
- Backup do Windows: preparado e testado em máquina de teste. **Não instalado**, por decisão do Lucas.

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
