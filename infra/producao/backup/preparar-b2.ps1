# Prepara o Backblaze B2 para a copia fora da VPS (banco-na-vps BV-B5; README de infra/producao, "Copia fora da VPS").
# Roda no computador do dono, no PowerShell do Windows (5.1 ou mais novo), sem instalar nada:
#
#   irm https://raw.githubusercontent.com/KhauanG/GenesisPDV-ERP/main/infra/producao/backup/preparar-b2.ps1 | iex
#
# Pergunta a chave mestra (sem mostrar) e o nome do bucket; cria o bucket privado com a trava (Object Lock compliance
# de 30 dias) e os prazos (D183), e uma chave limitada a ele que nao apaga nada (D185). Mostra os quatro valores que o
# "implantar.sh copia-externa configurar" pede na VPS. Nada e gravado neste computador, e a chave mestra so vai para o
# proprio Backblaze. De novo com o mesmo bucket: confere as regras e cria so outra chave
# (e oferece apagar as anteriores no Backblaze: uma chave que pode ter vazado vale ate ser apagada la).
# Texto sem acento de proposito: o PowerShell 5.1 le um arquivo sem BOM na pagina de codigo do Windows.
# Teste (testar-preparar-b2.sh): GENESIS_B2_API troca o endereco da API.

& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $api = 'https://api.backblazeb2.com'
    if ($env:GENESIS_B2_API) { $api = $env:GENESIS_B2_API }
    $diasTrava = 30
    # Oculta depois de N dias do envio; apaga N dias depois de oculto (e o tempo para recuperar o que alguem ocultar ou
    # trocar: README, "Se a VPS foi invadida"; em mensais/ e arquivos/, bem mais que os 3 meses entre um ensaio e outro,
    # D189). Os arquivos (fotos, XML) nao tem prazo de envio.
    $regras = @(
        @{ fileNamePrefix = 'diarios/'; daysFromUploadingToHiding = 30; daysFromHidingToDeleting = 30 },
        @{ fileNamePrefix = 'mensais/'; daysFromUploadingToHiding = 365; daysFromHidingToDeleting = 180 },
        @{ fileNamePrefix = 'arquivos/'; daysFromUploadingToHiding = $null; daysFromHidingToDeleting = 180 },
        @{ fileNamePrefix = 'conferencia/'; daysFromUploadingToHiding = 1; daysFromHidingToDeleting = 1 }
    )
    $podeNaVps = @('listBuckets', 'listAllBucketNames', 'listFiles', 'readFiles', 'writeFiles', 'readBucketRetentions')

    function Parar([string]$texto) {
        Write-Host ''
        Write-Host "ERRO: $texto" -ForegroundColor Red
        throw 'preparar-b2: parou'
    }

    # O codigo e a mensagem de um erro da API do Backblaze ({ status, code, message }).
    function Ler-Erro($e) {
        $texto = ''
        if ($e.ErrorDetails -and $e.ErrorDetails.Message) {
            $texto = $e.ErrorDetails.Message
        } elseif ($e.Exception.Response -and ($e.Exception.Response | Get-Member -Name GetResponseStream)) {
            try {
                $leitor = New-Object IO.StreamReader($e.Exception.Response.GetResponseStream())
                $texto = $leitor.ReadToEnd()
            } catch { $texto = '' }
        }
        try {
            $j = $texto | ConvertFrom-Json
            if ($j.code) { return @{ codigo = [string]$j.code; mensagem = [string]$j.message } }
        } catch { }
        return @{ codigo = ''; mensagem = $e.Exception.Message }
    }

    function Chamar([string]$nome, $corpo) {
        $json = ConvertTo-Json -InputObject $corpo -Depth 8 -Compress
        Invoke-RestMethod -Method Post -Uri "$script:urlApi/b2api/v4/$nome" -Headers @{ Authorization = $script:token } `
            -ContentType 'application/json' -Body $json -TimeoutSec 60
    }

    try {
        Write-Host 'Preparar o Backblaze B2 para a copia fora da VPS'
        Write-Host 'No site do Backblaze: Application Keys > Generate New Master Application Key.'
        Write-Host ''
        $idMestra = ([string](Read-Host 'keyID da chave mestra')).Trim()
        $segura = Read-Host 'applicationKey da chave mestra (nao aparece)' -AsSecureString
        $ponteiro = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($segura)
        try { $mestra = ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ponteiro)).Trim() }
        finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ponteiro) }
        if (-not $idMestra -or -not $mestra) { Parar 'faltou o keyID ou a applicationKey.' }
        $basica = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("${idMestra}:${mestra}"))
        $mestra = $null
        try {
            $conta = Invoke-RestMethod -Method Get -Uri "$api/b2api/v4/b2_authorize_account" -Headers @{ Authorization = $basica } -TimeoutSec 60
        } catch {
            $f = Ler-Erro $_
            Parar "o Backblaze nao aceitou a chave mestra ($($f.codigo) $($f.mensagem)). Confira o keyID e a applicationKey."
        }
        $basica = $null
        $armazem = $conta.apiInfo.storageApi
        $script:urlApi = $armazem.apiUrl
        $script:token = $conta.authorizationToken
        $faltam = @('listBuckets', 'writeBuckets', 'writeKeys', 'readBucketRetentions', 'writeBucketRetentions') |
            Where-Object { $armazem.allowed.capabilities -notcontains $_ }
        if ($faltam) { Parar "esta chave nao e a mestra (nao pode: $($faltam -join ', ')). Gere a Master Application Key no site." }
        Write-Host 'Chave mestra aceita.' -ForegroundColor Green

        Write-Host ''
        Write-Host 'Nome do bucket: unico no mundo, de 6 a 50 letras minusculas, numeros e hifen (ex.: copia-loja-7f3k2).'
        $nome = ([string](Read-Host 'Nome do bucket')).Trim()
        if ($nome -cnotmatch '^[a-z0-9][a-z0-9-]{4,48}[a-z0-9]$' -or $nome.StartsWith('b2-')) {
            Parar 'nome fora do formato (minusculas, numeros e hifen, de 6 a 50; nao pode comecar com b2-).'
        }

        $achados = @((Chamar 'b2_list_buckets' @{ accountId = $conta.accountId; bucketName = $nome }).buckets)
        $bucket = $achados | Where-Object { $_ -and $_.bucketName -eq $nome } | Select-Object -First 1
        $jaExistia = [bool]$bucket
        if ($bucket) {
            Write-Host "O bucket $nome ja existe nesta conta: conferindo as regras."
            if ($bucket.bucketType -ne 'allPrivate') { Parar "o bucket $nome nao e privado. Use outro nome." }
            if (-not $bucket.fileLockConfiguration.value.isFileLockEnabled) {
                Parar "o bucket $nome foi criado sem a trava (Object Lock). Use outro nome: este script cria um certo."
            }
            foreach ($r in $regras) {
                $igual = @($bucket.lifecycleRules) | Where-Object {
                    $_ -and $_.fileNamePrefix -eq $r.fileNamePrefix -and
                    $_.daysFromUploadingToHiding -eq $r.daysFromUploadingToHiding -and
                    $_.daysFromHidingToDeleting -eq $r.daysFromHidingToDeleting
                }
                if (-not $igual) { Parar "o bucket $nome nao tem o prazo certo para $($r.fileNamePrefix). Use outro nome: este script cria um certo." }
            }
            if (@($bucket.lifecycleRules).Count -ne $regras.Count) { Parar "o bucket $nome tem prazos a mais. Use outro nome: este script cria um certo." }
        } else {
            try {
                $bucket = Chamar 'b2_create_bucket' @{
                    accountId = $conta.accountId; bucketName = $nome; bucketType = 'allPrivate'
                    fileLockEnabled = $true; lifecycleRules = $regras
                }
            } catch {
                $f = Ler-Erro $_
                if ($f.codigo -eq 'duplicate_bucket_name') { Parar "o nome $nome ja e de outra pessoa. Rode de novo com outro nome." }
                Parar "o bucket nao foi criado ($($f.codigo) $($f.mensagem))."
            }
            Write-Host "Bucket $nome criado (privado, com os prazos)." -ForegroundColor Green
        }

        $trava = $bucket.fileLockConfiguration.value.defaultRetention
        if ($trava.mode -ne 'compliance' -or $trava.period.duration -ne $diasTrava -or $trava.period.unit -ne 'days') {
            $bucket = Chamar 'b2_update_bucket' @{
                accountId = $conta.accountId; bucketId = $bucket.bucketId
                defaultRetention = @{ mode = 'compliance'; period = @{ duration = $diasTrava; unit = 'days' } }
            }
            $trava = $bucket.fileLockConfiguration.value.defaultRetention
            if ($trava.mode -ne 'compliance' -or $trava.period.duration -ne $diasTrava) {
                Parar 'o Backblaze nao confirmou a trava de 30 dias. Rode de novo com o mesmo nome.'
            }
        }
        Write-Host "Trava conferida: nenhuma copia se apaga antes de $diasTrava dias." -ForegroundColor Green

        # As chaves que este script ja criou para este bucket: cada uma vale ate ser apagada no Backblaze.
        $antigas = @()
        if ($jaExistia) {
            try {
                $proxima = $null
                do {
                    $pedido = @{ accountId = $conta.accountId; maxKeyCount = 1000 }
                    if ($proxima) { $pedido.startApplicationKeyId = $proxima }
                    $pagina = Chamar 'b2_list_keys' $pedido
                    $antigas += @($pagina.keys | Where-Object { $_ -and $_.keyName -like 'genesis-vps-*' -and @($_.bucketIds) -contains $bucket.bucketId })
                    $proxima = $pagina.nextApplicationKeyId
                } while ($proxima)
            } catch {
                $antigas = @()
                Write-Host 'Nao deu para listar as chaves antigas: confira em Application Keys, no site, e apague as genesis-vps-* que sobrarem.' -ForegroundColor Yellow
            }
        }

        $chave = Chamar 'b2_create_key' @{
            accountId = $conta.accountId; capabilities = $podeNaVps; bucketIds = @($bucket.bucketId)
            keyName = 'genesis-vps-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
        }
        if (-not $chave.applicationKey) { Parar 'o Backblaze nao devolveu a chave limitada.' }

        Write-Host ''
        Write-Host 'Pronto. Na VPS, rode:  bash /opt/genesis/implantar.sh copia-externa configurar'
        Write-Host 'e cole estes quatro valores (a chave aparece so agora; nunca a cole no chat):'
        Write-Host ''
        Write-Host "  Endereco:              $($armazem.s3ApiUrl)"
        Write-Host "  Bucket:                $nome"
        Write-Host "  Identificacao (keyID): $($chave.applicationKeyId)"
        Write-Host "  Chave:                 $($chave.applicationKey)"
        Write-Host ''
        if ($antigas.Count -gt 0) {
            Write-Host "ATENCAO: ainda valem $($antigas.Count) chave(s) anterior(es) deste bucket:" -ForegroundColor Yellow
            foreach ($k in $antigas) { Write-Host "  $($k.keyName)  ($($k.applicationKeyId))" }
            Write-Host 'Se a VPS foi perdida ou invadida, apague agora. Se ela esta no ar, configure a nova primeiro (a copia para ate la).'
            $r = ([string](Read-Host 'Apagar as anteriores agora? [s/N]')).Trim()
            if ($r -match '^[sS]') {
                foreach ($k in $antigas) {
                    try {
                        $null = Chamar 'b2_delete_key' @{ applicationKeyId = $k.applicationKeyId }
                        Write-Host "  apagada: $($k.keyName)" -ForegroundColor Green
                    } catch {
                        Write-Host "  NAO apagada: $($k.keyName). Apague no site, em Application Keys." -ForegroundColor Red
                    }
                }
            } else {
                Write-Host 'Mantidas. Depois do configurar, apague no site, em Application Keys, as genesis-vps-* antigas.'
            }
            Write-Host ''
        }
        Write-Host 'Depois de configurar, feche esta janela. A chave mestra fica so no seu cofre, nunca na VPS.'
    } catch {
        if ($_.Exception.Message -ne 'preparar-b2: parou') {
            $f = Ler-Erro $_
            Write-Host ''
            Write-Host "ERRO: $($f.codigo) $($f.mensagem)" -ForegroundColor Red
        }
        Write-Host 'Nada foi mudado na VPS. Se precisar de ajuda, mande a sessao so a linha do ERRO, nunca as chaves.'
    } finally {
        $mestra = $null; $basica = $null; $chave = $null; $script:token = $null
    }
}
