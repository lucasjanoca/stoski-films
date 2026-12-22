# Publicar e voltar atrás

## Versão em produção: 1.0.1

| Parte | Versão |
| --- | --- |
| Site e painel | tag `v1.0.1`, commit `f17c7e8` |
| Worker | `7e1bfad6-c7c3-4715-96c4-f137f330580a` |
| Banco | migração `20261222050000` |

**Publicar:** branch, PR, teste `audit` aprovado e merge. O GitHub Pages publica sozinho. Alterações só de documentação também disparam a publicação, sem mudar o site.

**Voltar o site para a 1.0.0:** em uma branch nova a partir da `main`:

```bash
git rm -rq delivery && git checkout v1.0.0 -- delivery
git commit -m "Volta o site para a 1.0.0"
```

Abrir o PR e fazer o merge depois do teste. Restaurar a pasta evita conflitos com a documentação e preserva o histórico. Worker e banco não precisam de reversão. Os defeitos corrigidos na 1.0.1 voltam junto: usar só se ela causar algo pior.

**Parar e avaliar** se aparecer entrega trocada, arquivo diferente do original ou acesso indevido: revogar os links afetados, guardar horário e mensagem e só então reverter. Não restaurar o banco nem apagar arquivos por causa de um defeito de tela.

As tags `v1.0.0` e `v1.0.1` não mudam de commit.

---

# Histórico: roteiro do PR #13, concluído em 22/12/2026

> A publicação da retenção de 30 dias tem roteiro próprio em `docs/RETENCAO.md`.

Nenhum passo abaixo deve ser executado sem autorização expressa do Lucas. Duração estimada: 30 a 40 minutos, mais a espera do cron.

## Compatibilidade

| Combinação | Funciona? | Por quê |
| --- | --- | --- |
| Site novo + Worker atual + banco atual | Sim | O Worker `c31eea47` já lista partes com `after`/`nextAfter` e responde `Range` com 206; nenhuma rota nova é usada |
| Site antigo + Worker atual + banco novo | Sim | As funções mantêm nome, parâmetros e retorno; as colunas novas são ignoradas |
| Site novo + Worker atual + banco novo | Sim | Estado final |

Por isso cada passo pode ser desfeito sozinho. **O Worker não precisa de deploy.** Não publicar o Worker nesta entrega.

## Ordem

### 0. Antes (somente leitura)

- PR #13 com check verde e sem conflito; `main` ainda em `d9e5235`.
- Nenhum envio em andamento: painel sem uploads e a consulta abaixo com zero.
- Fora dos minutos 10 a 25 de cada hora (o cron roda no minuto 17).
- Executar `supabase/backup/export.sql` e guardar o JSON em local privado. O plano gratuito do Supabase não faz backup automático.

```sql
select count(*) filter (where state <> 'ready') as em_andamento, count(*) as arquivos, coalesce(sum(bytes),0) as bytes,
       (select count(*) from public.stoski_delivery_clients) clientes, (select count(*) from public.stoski_delivery_events) entregas,
       (select count(*) from public.stoski_delivery_links) links from public.stoski_delivery_files;
```

### 1. Site

Merge do PR #13 (merge commit, não squash). O GitHub Pages publica em poucos minutos. Aprovar se:

- as quatro páginas, `/admin.html` e `/delivery/` abrem sem erro no console;
- `/RELEASE_CHECKLIST.md` e `/delivery/worker/wrangler.production.jsonc` respondem 404, com a página própria;
- `/delivery/js/admin/uploader.js` contém `_loadServerParts`;
- o painel entra com Google e autenticador, e a entrega existente aparece;
- `/api/delivery/v1/admin/events` sem sessão responde 401.

O cartão "Presença" pode levar até 4 horas para trocar de imagem, por causa do cache.

### 2. Migração `20261221233000` (72 h e PIN)

Aprovar se o prazo padrão for 72 h, os totais da consulta do passo 0 forem iguais e um link de teste aceitar o PIN certo após um errado.

### 3. Migração `20261222003000` (limpeza e retenção desligada)

Aprovar se `metadata_grace_days` for nulo e os totais forem iguais. Depois do próximo minuto 17: Worker sem erro e totais ainda iguais. **Não ligar a retenção.**

### 4. Validação com pessoa

Uma entrega de teste criada pelo painel: enviar um vídeo grande, fechar a aba no meio, retomar, abrir o link com PIN, assistir, baixar o ZIP no Chrome e no Edge, revogar e excluir. O arquivo some do R2 após o cron.

## Quando voltar atrás

| Sinal | Ação |
| --- | --- |
| Página, login ou entrega não abre após o passo 1 | `git revert -m 1 <commit do merge>` na `main` e aguardar o Pages |
| PIN certo recusado ou envio novo falha após o passo 2 | `supabase/rollback/20261221233000_down.sql` (se o passo 3 já foi feito, reverter o 3 antes) |
| Cron com erro ou totais diferentes após o passo 3 | `supabase/rollback/20261222003000_down.sql` |
| Registro de entrega perdido | `supabase/backup/restore.sql` com o JSON do passo 0 |

Os scripts de reversão e de restauração são testados em `supabase/tests/delivery-db.sh`; as funções restauradas têm o mesmo hash das que estavam em produção em 21/12/2026. Os vídeos ficam só no R2, que não tem cópia: o Henrique deve manter os originais.
