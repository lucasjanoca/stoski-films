// Lê uma cópia semanal do R2 (backup/v1/stoski-AAAA-MM-DD.json.gz), confere e gera SQL que só INSERE o que falta.
// Uso: node supabase/backup/restaurar-nuvem.mjs copia.json.gz > restaurar.sql
// Não apaga nem sobrescreve. Testar o SQL em banco isolado antes; em produção, só com autorização.
// O arquivo e o SQL contêm dados pessoais: não colocar no repositório, em e-mail ou em chat.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const copia = JSON.parse(gunzipSync(readFileSync(process.argv[2])));
if (copia.format !== 1) throw new Error('formato desconhecido');
// Ordem das dependências: quem é referenciado vem antes.
const ordem = ['stoski_site_config', 'stoski_revisions', 'stoski_admins', 'stoski_delivery_quota', 'stoski_delivery_clients', 'stoski_delivery_events',
  'stoski_delivery_films', 'stoski_delivery_files', 'stoski_delivery_links', 'stoski_delivery_audit'];
const comSequencia = ['stoski_revisions', 'stoski_delivery_audit'];
const texto = (v) => "'" + JSON.stringify(v).replaceAll("'", "''") + "'";
const sql = ['begin;', 'set local standard_conforming_strings = on;'];
for (const t of ordem) {
  const linhas = copia.tables[t];
  if (!Array.isArray(linhas) || linhas.length !== copia.counts[t]) throw new Error('cópia incompleta: ' + t);
  if (!linhas.length) continue;
  const seq = comSequencia.includes(t);
  sql.push(`insert into public.${t} ${seq ? 'overriding system value ' : ''}select * from jsonb_populate_recordset(null::public.${t}, ${texto(linhas)}::jsonb) on conflict do nothing;`);
  if (seq) sql.push(`select setval(pg_get_serial_sequence('public.${t}','id'), (select max(id) from public.${t}));`);
}
sql.push('commit;');
console.log(sql.join('\n'));
console.error(`Cópia de ${copia.created_at}:`, JSON.stringify(copia.counts));
