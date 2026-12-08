param(
    [ValidateSet('start','stop','status','local')][string]$Action,
    [ValidateSet('auto','ngrok','localtunnel')][string]$Provider = 'auto'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$private = Join-Path $root '.radar-runtime\public'
$urlFile = Join-Path $root 'PUBLIC_URL.txt'
$access = Join-Path $private 'guest-password'
$ngrok = Join-Path $private 'ngrok.exe'
$ngrokLog = Join-Path $private 'ngrok.log'
$ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
$localTunnelLog = Join-Path $private 'localhost-run.log'
$publicHostFile = Join-Path $private 'public-host'
$gatewayScript = Join-Path $PSScriptRoot 'public-gateway.mjs'
$ngrokConfig = Join-Path $private 'ngrok.yml'
$ngrokPolicy = Join-Path $private 'ngrok-private.yml'
$ngrokAddress = '^https://[a-z0-9-]+\.ngrok-free\.(dev|app)$'
$temporaryAddress = '^https://[a-z0-9-]+\.(app\.)?lhr\.life$'
$project = @('-p','ventureradar-public','-f','compose.yaml','-f','compose.public.yaml')
$env:COMPOSE_PARALLEL_LIMIT = '1'

function Invoke-PublicCompose([string[]]$Arguments) {
    $standalone = Get-Command docker-compose.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($standalone) {
        & $standalone.Source @project @Arguments
        if ($LASTEXITCODE -eq 0) { return }
    }
    & docker.exe compose @project @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose failed for ventureradar-public.' }
}

function Find-PublicProcess($Entry) {
    $pidPath = Join-Path $private "$Entry.pid"
    if (!(Test-Path -LiteralPath $pidPath)) { return }
    $value = (Get-Content -LiteralPath $pidPath -Raw).Trim()
    if ($value -notmatch '^\d+$') { return }
    $running = Get-CimInstance Win32_Process -Filter "ProcessId=$value" -ErrorAction SilentlyContinue
    $expected = switch ($Entry) {
        'gateway' { $gatewayScript }
        'ngrok' { $ngrok }
        'localhost-run' { '80:127.0.0.1:3213 nokey@localhost.run' }
    }
    if ($running -and $running.CommandLine -and $running.CommandLine.Contains($expected)) { return $running }
}

function Test-PublicAddress([string]$Url) {
    if ($Url -notmatch $ngrokAddress -and $Url -notmatch $temporaryAddress) { return $false }
    $settings = New-Object System.Net.Http.HttpClientHandler
    $settings.AllowAutoRedirect = $false
    $client = New-Object System.Net.Http.HttpClient($settings)
    $client.Timeout = [TimeSpan]::FromSeconds(10)
    try {
        $client.DefaultRequestHeaders.Add('ngrok-skip-browser-warning', '1')
        $challenge = $client.GetAsync($Url).GetAwaiter().GetResult()
        if ([int]$challenge.StatusCode -ne 401 -or ($challenge.Headers.WwwAuthenticate -join ',') -notlike '*realm="VentureRadar"*') { return $false }
        $credential = 'guest:' + ([IO.File]::ReadAllText($access)).Trim()
        $client.DefaultRequestHeaders.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue('Basic', [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($credential)))
        $health = $client.GetAsync("$Url/api/live/health").GetAwaiter().GetResult()
        return $health.IsSuccessStatusCode -and $health.Content.ReadAsStringAsync().GetAwaiter().GetResult() -match '"status"\s*:\s*"ok"'
    } catch { return $false }
    finally { $client.Dispose() }
}

function Show-PublicStatus {
    if (!(Find-PublicProcess 'gateway') -or (!(Find-PublicProcess 'ngrok') -and !(Find-PublicProcess 'localhost-run')) -or !(Test-Path -LiteralPath $urlFile)) {
        Write-Host 'Public tunnel is stopped. Run START_PUBLIC.cmd.'
        return $false
    }
    $url = (Get-Content -LiteralPath $urlFile -Raw).Trim()
    if (Test-PublicAddress $url) {
        Write-Host "Public HTTPS: $url"
        if ($url -match $temporaryAddress) { Write-Host 'Temporary localhost.run address. It may change or expire.' }
        else { Write-Host 'Assigned ngrok free domain. It stays the same when restarting the agent.' }
        return $true
    }
    Write-Host "External address not verified: $url"
    return $false
}

if ($Action -eq 'status') { if (Show-PublicStatus) { exit 0 }; exit 1 }
if ($Action -eq 'stop') {
    foreach ($entry in @('ngrok','localhost-run','gateway')) {
        $running = Find-PublicProcess $entry
        if ($running) { Stop-Process -Id $running.ProcessId }
    }
    if (Test-Path -LiteralPath $urlFile) { Remove-Item -LiteralPath $urlFile }
    if (Test-Path -LiteralPath $publicHostFile) { Remove-Item -LiteralPath $publicHostFile }
    Invoke-PublicCompose @('stop')
    exit 0
}

if (!(Test-Path -LiteralPath (Join-Path $root 'delivery\live.json') -PathType Leaf)) {
    throw 'The verified portable LIVE bundle delivery/live.json is required.'
}
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
New-Item -ItemType Directory -Force -Path $private | Out-Null
if (!(Test-Path -LiteralPath $access)) {
    $bytes = New-Object byte[] 24
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    [IO.File]::WriteAllText($access, [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant())
}
Invoke-PublicCompose @('up','--wait','--wait-timeout','120')
if (!(Find-PublicProcess 'gateway')) {
    $gateway = Start-Process -FilePath $node -ArgumentList "`"$gatewayScript`" `"$access`"" -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $private 'gateway.out.log') -RedirectStandardError (Join-Path $private 'gateway.err.log')
    Set-Content -LiteralPath (Join-Path $private 'gateway.pid') -Value $gateway.Id -Encoding Ascii
    for ($i = 0; $i -lt 20; $i++) {
        try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri 'http://127.0.0.1:3213/' | Out-Null }
        catch { if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) { break } }
        Start-Sleep -Milliseconds 500
    }
    if ($i -eq 20 -or !(Find-PublicProcess 'gateway')) { throw 'Guest gateway did not start in protected mode.' }
}
if ($Action -eq 'local') { Write-Host 'Guest gateway: http://127.0.0.1:3213/'; exit 0 }
function Set-VerifiedAddress([string]$Log, [string]$Pattern, [string]$Entry) {
    for ($i = 0; $i -lt 12; $i++) {
        $recent = [string](Get-Content -LiteralPath $Log -Raw -ErrorAction SilentlyContinue)
        $match = [regex]::Matches($recent, $Pattern) | Select-Object -Last 1
        if ($match) {
            $candidate = $match.Value
            [IO.File]::WriteAllText($publicHostFile, ([Uri]$candidate).Host)
            if (Test-PublicAddress $candidate) {
                [IO.File]::WriteAllText($urlFile, $candidate)
                Write-Host "Public HTTPS: $candidate"
                return $true
            }
        }
        if (!(Find-PublicProcess $Entry)) { break }
        Start-Sleep -Seconds 2
    }
    return $false
}

if ($Provider -ne 'localtunnel' -and ((Test-Path -LiteralPath $ngrokConfig) -or $env:NGROK_AUTHTOKEN)) {
    if (!(Test-Path -LiteralPath $ngrok)) {
        $archive = Join-Path $private 'ngrok-download.zip'
        $architecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
        Invoke-WebRequest "https://bin.ngrok.com/c/bNyj1mQVY4c/ngrok-v3-stable-windows-$architecture.zip" -UseBasicParsing -OutFile $archive
        Expand-Archive -LiteralPath $archive -DestinationPath $private -Force
        $signature = Get-AuthenticodeSignature -LiteralPath $ngrok
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'ngrok') { throw 'ngrok signature verification failed.' }
    }
    [IO.File]::WriteAllText($ngrokPolicy, "version: 3`nagent:`n  web_addr: false`n")
    if (!(Find-PublicProcess 'ngrok')) {
        $options = "--config `"$ngrokPolicy`""
        if (Test-Path -LiteralPath $ngrokConfig) { $options = "--config `"$ngrokConfig`" $options" }
        $tunnel = Start-Process -FilePath $ngrok -ArgumentList "http http://127.0.0.1:3213 --inspect=false --log=stdout --log-format=json $options" -WorkingDirectory $private -WindowStyle Hidden -PassThru -RedirectStandardOutput $ngrokLog -RedirectStandardError (Join-Path $private 'ngrok.err.log')
        Set-Content -LiteralPath (Join-Path $private 'ngrok.pid') -Value $tunnel.Id -Encoding Ascii
    }
    if (Set-VerifiedAddress $ngrokLog 'https://[a-z0-9-]+\.ngrok-free\.(app|dev)' 'ngrok') {
        $backup = Find-PublicProcess 'localhost-run'
        if ($backup) { Stop-Process -Id $backup.ProcessId }
        exit 0
    }
    $failed = Find-PublicProcess 'ngrok'
    if ($failed) { Stop-Process -Id $failed.ProcessId }
}
if ($Provider -eq 'ngrok') { throw 'Connect the ngrok account first. See https://dashboard.ngrok.com/get-started/your-authtoken .' }

if (!(Find-PublicProcess 'localhost-run')) {
    $knownHosts = Join-Path $private 'localhost-run-known-hosts'
    # ED25519 key verified against the provider fingerprint at https://localhost.run/docs/security.
    [IO.File]::WriteAllText($knownHosts, "localhost.run ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILVqOuSMnyeGDVO1lG6EaG5In/dXABCchhmHKkuRU2s9`n")
    $backup = Start-Process -FilePath $ssh -ArgumentList "-F NUL -o `"UserKnownHostsFile=$knownHosts`" -o StrictHostKeyChecking=yes -o BatchMode=yes -o PreferredAuthentications=none -o ConnectTimeout=8 -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -T -R 80:127.0.0.1:3213 nokey@localhost.run" -WindowStyle Hidden -PassThru -RedirectStandardOutput $localTunnelLog -RedirectStandardError (Join-Path $private 'localhost-run.err.log')
    Set-Content -LiteralPath (Join-Path $private 'localhost-run.pid') -Value $backup.Id -Encoding Ascii
}
if (Set-VerifiedAddress $localTunnelLog 'https://[a-z0-9-]+\.(?:app\.)?lhr\.life' 'localhost-run') {
    Write-Host 'Temporary fallback. Sign in to ngrok for a static free address.'
    exit 0
}
if (Test-Path -LiteralPath $urlFile) { Remove-Item -LiteralPath $urlFile }
if (Test-Path -LiteralPath $publicHostFile) { Remove-Item -LiteralPath $publicHostFile }
throw 'No public address passed the guest access check. See .radar-runtime/public/ logs.'
