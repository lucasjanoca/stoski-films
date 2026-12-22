#!/usr/bin/env python3
"""Backup criptografado, somente leitura, das tabelas Stoski do projeto compartilhado.

Pré-requisitos e recuperação: docs/BACKUP-STOSKI.md.
Não contém credenciais e não grava o dump em texto claro no disco.
"""
import hashlib
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

PROJECT = "yncspxfsvlqdnodlsosb"
TABLES = (
    "private.stoski_security",
    "public.stoski_admins",
    "public.stoski_delivery_audit",
    "public.stoski_delivery_clients",
    "public.stoski_delivery_events",
    "public.stoski_delivery_files",
    "public.stoski_delivery_films",
    "public.stoski_delivery_links",
    "public.stoski_delivery_quota",
    "public.stoski_delivery_rate",
    "public.stoski_delivery_sessions",
    "public.stoski_revisions",
    "public.stoski_site_config",
)

def required(name):
    value = os.environ.get(name, "").strip()
    if not value:
        raise ValueError(f"Configure {name} no ambiente local antes de executar.")
    return value

def configuration():
    host = required("PGHOST")
    user = required("PGUSER")
    if not (
        (host == f"db.{PROJECT}.supabase.co" and user == "postgres")
        or (
            host.endswith(".pooler.supabase.com")
            and user == f"postgres.{PROJECT}"
        )
    ):
        raise ValueError("Conexão não corresponde ao projeto InfoTech Identity autorizado.")
    if os.environ.get("PGPORT", "5432") != "5432":
        raise ValueError("Use a conexão direta ou o Session pooler na porta 5432.")
    if os.environ.get("PGDATABASE", "postgres") != "postgres":
        raise ValueError("Banco inesperado. Use postgres.")
    if os.environ.get("PGPASSWORD"):
        raise ValueError("Evite PGPASSWORD. Use o arquivo de senhas protegido do PostgreSQL.")
    cert = Path(required("PGSSLROOTCERT")).expanduser().resolve(strict=True)
    if not cert.is_file():
        raise ValueError("PGSSLROOTCERT deve apontar para o certificado CA do Supabase.")
    output = Path(required("STOSKI_BACKUP_DIR")).expanduser().resolve(strict=True)
    if not output.is_dir():
        raise ValueError("STOSKI_BACKUP_DIR deve ser uma pasta privada existente.")
    if any((parent / ".git").exists() for parent in (output, *output.parents)):
        raise ValueError("Não armazene backups em um repositório Git.")
    repo = Path(__file__).resolve().parents[2]
    if output == repo or repo in output.parents:
        raise ValueError("Não armazene backups na pasta do projeto.")
    recipient = required("STOSKI_BACKUP_RECIPIENT").upper().replace(" ", "")
    if not re.fullmatch(r"[A-F0-9]{40}|[A-F0-9]{64}", recipient):
        raise ValueError("Informe a impressão digital completa da chave OpenPGP confiável.")
    env = os.environ.copy()
    for key in ("PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE"):
        env.pop(key, None)
    env["PGSSLMODE"] = "verify-full"
    env["PGSSLROOTCERT"] = str(cert)
    env["PGCONNECT_TIMEOUT"] = "15"
    return host, user, output, recipient, env

def sha256(file):
    digest = hashlib.sha256()
    with file.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()

def main():
    os.umask(0o077)
    host, user, output, recipient, env = configuration()
    dump = shutil.which("pg_dump")
    gpg = shutil.which("gpg")
    if not dump or not gpg:
        raise RuntimeError("Instale pg_dump (PostgreSQL 17 ou mais recente) e GnuPG no PATH.")
    version = subprocess.check_output([dump, "--version"], text=True)
    major = re.search(r"\b(\d+)(?:\.\d+)+", version)
    if not major or int(major.group(1)) < 17:
        raise RuntimeError("pg_dump precisa ser compatível com PostgreSQL 17.")
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    final = output / f"stoski-{timestamp}-{uuid.uuid4().hex[:8]}.dump.gpg"
    with tempfile.TemporaryDirectory(prefix=".stoski-backup-", dir=output) as temp:
        encrypted = Path(temp) / "backup.gpg"
        args = [
            dump, "--format=custom", "--strict-names", "--no-password",
            "--lock-wait-timeout=5s", "--host", host, "--port", "5432",
            "--username", user, "--dbname", "postgres",
        ]
        args.extend(f"--table={name}" for name in TABLES)
        # O dump sai diretamente para a criptografia; não há dump não criptografado no disco.
        producer = subprocess.Popen(args, env=env, stdout=subprocess.PIPE)
        try:
            assert producer.stdout is not None
            consumer = subprocess.run(
                [gpg, "--batch", "--no-tty", "--encrypt", "--recipient", recipient, "--output", str(encrypted)],
                stdin=producer.stdout, check=False,
            )
            producer.stdout.close()
            dump_status = producer.wait()
            if consumer.returncode != 0 or dump_status != 0:
                raise RuntimeError("Backup não concluído; nenhum arquivo parcial será publicado.")
        finally:
            if producer.stdout:
                producer.stdout.close()
            if producer.poll() is None:
                producer.kill()
                producer.wait()
        if not encrypted.is_file() or encrypted.stat().st_size <= 0:
            raise RuntimeError("Arquivo criptografado ausente ou vazio.")
        digest = sha256(encrypted)
        os.replace(encrypted, final)
        checksum = final.with_name(final.name + ".sha256")
        with checksum.open("x", encoding="ascii") as handle:
            handle.write(f"{digest}  {final.name}\n")
    print(f"Backup criptografado concluído: {final.name}")
    print(f"SHA-256: {digest}")
    print("Valide de tempos em tempos a descriptografia e a restauração em ambiente isolado.")

if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as exc:
        raise SystemExit(f"Falha: {exc}")
