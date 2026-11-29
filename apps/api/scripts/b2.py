#!/usr/bin/env python3
"""Cliente mínimo da API nativa do Backblaze B2, para o scripts/backup.sh (sem dependências).

  b2.py upload <ficheiro> <nome no bucket>
  b2.py latest <prefixo>                    → imprime o nome mais recente com esse prefixo
  b2.py download <nome no bucket> <ficheiro>

Credenciais pelo ambiente (nunca pela linha de comandos): B2_KEY_ID, B2_APP_KEY, B2_BUCKET.
A chave deve ser de aplicação, limitada a este bucket. O prazo de conservação das cópias no B2
define-se nas regras de ciclo de vida do próprio bucket.
"""
import base64
import hashlib
import json
import os
import sys
import urllib.parse
import urllib.request

API = "https://api.backblazeb2.com/b2api/v2"


def call(url, token=None, data=None, headers=None, basic=None, raw=False):
    h = dict(headers or {})
    if token:
        h["Authorization"] = token
    if basic:
        h["Authorization"] = "Basic " + base64.b64encode(basic.encode()).decode()
    body = data if isinstance(data, (bytes, type(None))) else json.dumps(data).encode()
    req = urllib.request.Request(url, data=body, headers=h, method="POST" if body is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return r.read() if raw else json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:300]
        sys.exit(f"B2 {e.code}: {detail}")


def session():
    key_id, app_key, bucket = (os.environ.get(k, "") for k in ("B2_KEY_ID", "B2_APP_KEY", "B2_BUCKET"))
    if not (key_id and app_key and bucket):
        sys.exit("B2_KEY_ID, B2_APP_KEY e B2_BUCKET têm de estar definidos")
    auth = call(f"{API}/b2_authorize_account", basic=f"{key_id}:{app_key}")
    api_url, token = auth["apiUrl"], auth["authorizationToken"]
    allowed = auth.get("allowed") or {}
    bucket_id = allowed.get("bucketId") if allowed.get("bucketName") == bucket else None
    if not bucket_id:
        found = call(f"{api_url}/b2api/v2/b2_list_buckets", token, {"accountId": auth["accountId"], "bucketName": bucket})
        if not found.get("buckets"):
            sys.exit(f"bucket {bucket} não encontrado (ou a chave não tem acesso)")
        bucket_id = found["buckets"][0]["bucketId"]
    return {"api": api_url, "token": token, "bucket": bucket, "bucket_id": bucket_id, "download": auth["downloadUrl"]}


def upload(path, name):
    s = session()
    up = call(f"{s['api']}/b2api/v2/b2_get_upload_url", s["token"], {"bucketId": s["bucket_id"]})
    with open(path, "rb") as f:
        content = f.read()
    res = call(up["uploadUrl"], up["authorizationToken"], content, {
        "X-Bz-File-Name": urllib.parse.quote(name, safe="/"),
        "Content-Type": "application/octet-stream",
        "X-Bz-Content-Sha1": hashlib.sha1(content).hexdigest(),
    })
    if int(res.get("contentLength", -1)) != len(content):
        sys.exit("B2: o tamanho gravado não bate certo com o ficheiro")
    print(res["fileName"])


def latest(prefix):
    s = session()
    names, start = [], None
    while True:
        body = {"bucketId": s["bucket_id"], "prefix": prefix, "maxFileCount": 1000}
        if start:
            body["startFileName"] = start
        page = call(f"{s['api']}/b2api/v2/b2_list_file_names", s["token"], body)
        names += [f["fileName"] for f in page.get("files", [])]
        start = page.get("nextFileName")
        if not start:
            break
    if not names:
        sys.exit(f"nenhuma cópia em {prefix}")
    print(max(names))  # os nomes levam a data UTC, por isso o maior é o mais recente


def download(name, out):
    s = session()
    url = f"{s['download']}/file/{urllib.parse.quote(s['bucket'])}/{urllib.parse.quote(name, safe='/')}"
    data = call(url, s["token"], raw=True)
    with open(out, "wb") as f:
        f.write(data)


if __name__ == "__main__":
    cmd, *args = sys.argv[1:] or ["?"]
    {"upload": upload, "latest": latest, "download": download}.get(cmd, lambda *_: sys.exit(__doc__))(*args)
