#!/usr/bin/env bash
# Teste do preparar-b2.ps1 (banco-na-vps BV-B5) contra um Backblaze de mentira (python3, a API nativa v4), num terminal
# de mentira: o bucket com a trava e os prazos, a chave limitada, o que aparece na tela, rodar de novo e as recusas.
# Sempre confere que o arquivo é só ASCII (o PowerShell 5.1 do Windows lê sem BOM). Sem o pwsh na máquina, só isso:
# o resto fica "não coberto" (saída 0, dito na tela). O PowerShell 5.1 de verdade só o do dono confirma.
#
#   bash infra/producao/backup/testar-preparar-b2.sh      # PWSH=<caminho do pwsh>, se não estiver no PATH
set -euo pipefail

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT=$AQUI/preparar-b2.ps1
falha() {
  printf '\033[1;31mFALHOU: %s\033[0m\n' "$*" >&2
  exit 1
}
! LC_ALL=C grep -n '[^ -~]' "$SCRIPT" || falha "o preparar-b2.ps1 tem caractere fora do ASCII"
printf '\033[1;32m✓\033[0m preparar-b2.ps1 só em ASCII\n'
PWSH=${PWSH:-$(command -v pwsh || true)}
if [ -z "$PWSH" ]; then
  printf '\033[1;33mpreparar-b2.ps1: NÃO COBERTO além disso (sem o pwsh nesta máquina).\033[0m\n'
  exit 0
fi

PWSH=$PWSH SCRIPT=$SCRIPT python3 - <<'PY'
import base64, http.server, json, os, pty, re, select, sys, threading, time

ID, MESTRA = "id-mestra-de-teste", "chave-mestra-de-teste"
CAPS = ["listBuckets", "writeBuckets", "deleteBuckets", "listKeys", "writeKeys", "deleteKeys", "readBucketRetentions", "writeBucketRetentions", "deleteFiles"]
estado = {}

def zerar():
    estado.update(buckets={}, chaves=[], chamadas=[], caps=CAPS, listadas=[], apagadas=[], lista_falha=False)

class B2(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def responder(self, codigo, corpo):
        b = json.dumps(corpo).encode()
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)
    def erro(self, codigo, code, msg="recusado"):
        self.responder(codigo, {"status": codigo, "code": code, "message": msg})
    def do_GET(self):
        certo = "Basic " + base64.b64encode(f"{ID}:{MESTRA}".encode()).decode()
        if self.path != "/b2api/v4/b2_authorize_account" or self.headers["Authorization"] != certo:
            return self.erro(401, "unauthorized")
        raiz = f"http://127.0.0.1:{self.server.server_port}"
        self.responder(200, {"accountId": "conta", "authorizationToken": "token-de-teste", "apiInfo": {"storageApi": {
            "apiUrl": raiz, "s3ApiUrl": "https://s3.us-east-005.backblazeb2.com",
            "allowed": {"buckets": None, "capabilities": estado["caps"], "namePrefix": None}}}})
    def do_POST(self):
        c = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        nome = self.path.rsplit("/", 1)[1]
        estado["chamadas"].append(nome)
        if self.headers["Authorization"] != "token-de-teste" or not self.path.startswith("/b2api/v4/"):
            return self.erro(401, "bad_auth_token")
        if nome == "b2_list_buckets":
            b = estado["buckets"].get(c["bucketName"])
            return self.responder(200, {"buckets": [b] if b else []})
        if nome == "b2_create_bucket":
            if c["bucketName"] == "nome-de-outro":
                return self.erro(400, "duplicate_bucket_name", "Bucket name is already in use.")
            assert c["fileLockEnabled"] is True and c["bucketType"] == "allPrivate" and c["accountId"] == "conta"
            b = {"bucketId": "b1", "bucketName": c["bucketName"], "bucketType": c["bucketType"], "lifecycleRules": c["lifecycleRules"],
                 "fileLockConfiguration": {"isClientAuthorizedToRead": True, "value": {"isFileLockEnabled": True,
                     "defaultRetention": {"mode": None, "period": None}}}}
            estado["buckets"][c["bucketName"]] = b
            return self.responder(200, b)
        if nome == "b2_update_bucket":
            b = next(x for x in estado["buckets"].values() if x["bucketId"] == c["bucketId"])
            b["fileLockConfiguration"]["value"]["defaultRetention"] = c["defaultRetention"]
            return self.responder(200, b)
        if nome == "b2_create_key":
            estado["chaves"].append(c)
            return self.responder(200, {"applicationKeyId": "ID_LIMITADA", "applicationKey": "CHAVE_LIMITADA"})
        if nome == "b2_list_keys":
            if estado["lista_falha"]:
                return self.erro(503, "service_unavailable")
            # Uma chave por página.
            i = int(c.get("startApplicationKeyId") or 0)
            resto = estado["listadas"][i:]
            return self.responder(200, {"keys": resto[:1], "nextApplicationKeyId": str(i + 1) if len(resto) > 1 else None})
        if nome == "b2_delete_key":
            estado["apagadas"].append(c["applicationKeyId"])
            return self.responder(200, c)
        self.erro(400, "bad_request")

servidor = http.server.ThreadingHTTPServer(("127.0.0.1", 0), B2)
threading.Thread(target=servidor.serve_forever, daemon=True).start()

def rodar(idm, mestra, bucket, apagar=None):
    pid, fd = pty.fork()
    if pid == 0:
        os.environ.update(GENESIS_B2_API=f"http://127.0.0.1:{servidor.server_port}", NO_PROXY="127.0.0.1", no_proxy="127.0.0.1",
                          TERM="dumb", NO_COLOR="1", POWERSHELL_TELEMETRY_OPTOUT="1", POWERSHELL_UPDATECHECK="Off")
        # Como no computador do dono: o texto do arquivo pelo iex.
        os.execv(os.environ["PWSH"], ["pwsh", "-NoProfile", "-NoLogo", "-Command", "Get-Content -Raw $env:SCRIPT | iex"])
    perguntas = [("keyID da chave mestra:", idm), ("(nao aparece):", mestra), ("Nome do bucket:", bucket)]
    if apagar is not None: perguntas.append(("[s/N]:", apagar))
    tela, visto, fim = b"", 0, time.time() + 90
    while time.time() < fim:
        if select.select([fd], [], [], 0.5)[0]:
            try: p = os.read(fd, 65536)
            except OSError: break
            if not p: break
            tela += p
            if b"\x1b[6n" in p: os.write(fd, b"\x1b[1;1R")
        texto = tela.decode("utf-8", "ignore")
        # Só a pergunta de verdade: a última ocorrência (a explicação do nome também tem os dois-pontos).
        if perguntas and re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", texto[visto:]).rstrip().endswith(perguntas[0][0]):
            r = perguntas.pop(0)[1]
            visto = len(texto)
            os.write(fd, (r + "\r").encode())
    else:
        os.kill(pid, 9)
        sys.exit("FALHOU: tempo esgotado\n" + tela.decode("utf-8", "ignore"))
    os.waitpid(pid, 0)
    texto = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", tela.decode("utf-8", "ignore"))
    confere(MESTRA not in texto, "a chave mestra apareceu na tela", texto)
    return texto

def confere(c, msg, texto=""):
    if not c: sys.exit(f"\033[1;31mFALHOU: {msg}\033[0m\n{texto}\n{json.dumps(estado)}")
def ok(m): print(f"\033[1;32m✓\033[0m {m}", flush=True)

zerar()
t = rodar(ID, MESTRA, "copia-de-teste")
b = estado["buckets"].get("copia-de-teste")
confere(b, "o bucket não foi criado", t)
confere([(r["fileNamePrefix"], r["daysFromUploadingToHiding"], r["daysFromHidingToDeleting"]) for r in b["lifecycleRules"]] ==
        [("diarios/", 30, 30), ("mensais/", 365, 180), ("arquivos/", None, 180), ("conferencia/", 1, 1)], "prazos", t)
confere(b["fileLockConfiguration"]["value"]["defaultRetention"] == {"mode": "compliance", "period": {"duration": 30, "unit": "days"}}, "trava", t)
k = estado["chaves"][0]
confere(k["bucketIds"] == ["b1"] and sorted(k["capabilities"]) == sorted(["listBuckets", "listAllBucketNames", "listFiles", "readFiles",
        "writeFiles", "readBucketRetentions"]) and re.fullmatch(r"[A-Za-z0-9-]{1,100}", k["keyName"]), "chave limitada", t)
for v in ("https://s3.us-east-005.backblazeb2.com", "copia-de-teste", "ID_LIMITADA", "CHAVE_LIMITADA"):
    confere(v in t, f"faltou {v} na tela", t)
ok("bucket privado com a trava de 30 dias e os prazos, chave só dele e sem deleteFiles, os quatro valores na tela; a chave mestra não aparece")

estado["chamadas"] = []
t = rodar(ID, MESTRA, "copia-de-teste")
confere(estado["chamadas"] == ["b2_list_buckets", "b2_list_keys", "b2_create_key"] and "ATENCAO" not in t and "CHAVE_LIMITADA" in t, "de novo deveria só criar outra chave", t)
# As chaves anteriores deste bucket (nem a de outro bucket, nem a que não é do script): avisa, e só apaga com o "s".
estado["listadas"] = [
    {"keyName": "genesis-vps-20260101-000000", "applicationKeyId": "VELHA1", "bucketIds": ["b1"]},
    {"keyName": "genesis-vps-20260102-000000", "applicationKeyId": "OUTRO_BUCKET", "bucketIds": ["b9"]},
    {"keyName": "outra-coisa", "applicationKeyId": "OUTRA", "bucketIds": ["b1"]},
    {"keyName": "genesis-vps-20260103-000000", "applicationKeyId": "VELHA2", "bucketIds": ["b1"]}]
t = rodar(ID, MESTRA, "copia-de-teste", "")
confere("ainda valem 2 chave(s)" in t and "VELHA1" in t and "VELHA2" in t and "OUTR" not in t and not estado["apagadas"], "aviso das chaves antigas", t)
t = rodar(ID, MESTRA, "copia-de-teste", "s")
confere(estado["apagadas"] == ["VELHA1", "VELHA2"] and "CHAVE_LIMITADA" in t, "apagar as antigas", t)
estado["lista_falha"] = True
t = rodar(ID, MESTRA, "copia-de-teste")
confere("Nao deu para listar as chaves antigas" in t and "CHAVE_LIMITADA" in t, "a lista das chaves que falha só avisa", t)
ok("chaves anteriores do mesmo bucket: avisa, apaga só essas e só com a confirmação; se a lista falha, avisa e segue")
b["lifecycleRules"].pop()
estado["chamadas"] = []
t = rodar(ID, MESTRA, "copia-de-teste")
confere("nao tem o prazo certo" in t and "b2_create_key" not in estado["chamadas"], "prazo errado deveria parar", t)
ok("de novo com o mesmo bucket: confere e cria só outra chave; com um prazo diferente, para")

zerar()
t = rodar(ID, "errada-de-teste", "copia-de-teste")
confere("nao aceitou a chave mestra" in t and not estado["chamadas"], "chave errada", t)
t = rodar(ID, MESTRA, "nome-de-outro")
confere("ja e de outra pessoa" in t and not estado["chaves"], "nome repetido", t)
t = rodar(ID, MESTRA, "Nome_Ruim")
confere("nome fora do formato" in t and not estado["chaves"], "nome ruim", t)
estado["caps"] = ["listFiles"]
t = rodar(ID, MESTRA, "copia-de-teste")
confere("nao e a mestra" in t and not estado["buckets"], "chave que não é a mestra", t)
ok("chave errada ou que não é a mestra, nome de outra pessoa e nome fora do formato: param com o motivo, sem criar chave")
PY
printf '\n\033[1;32mpreparar-b2.ps1 OK (pwsh %s).\033[0m\n' "$("$PWSH" -NoProfile -Command '$PSVersionTable.PSVersion.ToString()')"
