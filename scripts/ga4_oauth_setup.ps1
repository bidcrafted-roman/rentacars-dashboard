<#
  OAuth-доступ дашборда к GA4 (вместо сервисного аккаунта). Запускать на своём компьютере, Windows PowerShell 5.1+.

  1. Берёт JSON OAuth-клиента типа «Компьютер» (client_secret_*.json) из папки «Загрузки» или из -ClientFile.
  2. Открывает браузер: войдите в аккаунт с доступом к ресурсу GA4 и разрешите просмотр данных Google Analytics.
  3. Записывает клиент и refresh-токен в секреты GitHub (GA4_OAUTH_CLIENT, GA4_OAUTH_REFRESH_TOKEN)
     и удаляет файл клиента. Токены на экран не выводятся.

  Повторный запуск выдаёт новый токен (например, если доступ был отозван).
#>
param(
  [string]$ClientFile = "",
  [string]$Repo = "bidcrafted-roman/rentacars-dashboard",
  [string]$PropertyId = "459693075",
  [switch]$KeepClientFile,
  [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Web

$gh = (Get-Command gh -ErrorAction SilentlyContinue).Source
if (-not $gh) { $gh = Join-Path $env:ProgramFiles 'GitHub CLI\gh.exe' }
if (-not (Test-Path $gh)) { throw 'Не найден GitHub CLI (gh).' }

if (-not $ClientFile) {
  $f = Get-ChildItem (Join-Path $env:USERPROFILE 'Downloads') -Filter 'client_secret_*.json' -ErrorAction SilentlyContinue |
       Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $f) { throw 'В папке «Загрузки» нет файла client_secret_*.json.' }
  $ClientFile = $f.FullName
}
$raw = Get-Content -Raw -Encoding UTF8 $ClientFile
$json = $raw | ConvertFrom-Json
$c = if ($json.installed) { $json.installed } else { $json.web }
if (-not $c -or -not $c.client_id -or -not $c.client_secret) { throw 'Файл не похож на OAuth-клиент Google.' }

function ConvertTo-Base64Url([byte[]]$b) { [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_') }
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$b = New-Object byte[] 32; $rng.GetBytes($b); $verifier = ConvertTo-Base64Url $b
$challenge = ConvertTo-Base64Url ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::ASCII.GetBytes($verifier)))
$b = New-Object byte[] 16; $rng.GetBytes($b); $state = ConvertTo-Base64Url $b

$tcp = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0)
$tcp.Start(); $port = $tcp.LocalEndpoint.Port; $tcp.Stop()
$redirect = "http://localhost:$port/"
$listener = New-Object Net.HttpListener
$listener.Prefixes.Add($redirect)
$listener.Start()

$query = [ordered]@{
  client_id = $c.client_id; redirect_uri = $redirect; response_type = 'code'
  scope = 'https://www.googleapis.com/auth/analytics.readonly'
  access_type = 'offline'; prompt = 'consent select_account'
  code_challenge = $challenge; code_challenge_method = 'S256'; state = $state
}
$qs = ($query.GetEnumerator() | ForEach-Object { $_.Key + '=' + [Uri]::EscapeDataString([string]$_.Value) }) -join '&'
$authUrl = "https://accounts.google.com/o/oauth2/v2/auth?$qs"
$urlFile = Join-Path $env:TEMP 'rentacars_ga4_oauth_url.txt'
Set-Content -LiteralPath $urlFile -Value $authUrl -Encoding ASCII
Write-Host ''
Write-Host 'Выберите аккаунт с доступом к GA4 «RentaCars new» и разрешите просмотр данных Google Analytics.'
Write-Host 'Если Google предупредит, что приложение не проверено: «Дополнительно» → «Перейти на страницу Rentacars dashboard».'
Write-Host "Ссылка на окно согласия сохранена в $urlFile"
if (-not $NoBrowser) { try { Start-Process $authUrl } catch { Write-Warning 'Браузер не открылся — откройте ссылку из файла вручную.' } }
Write-Host 'Жду ответа Google...'

try {
  $ctx = $listener.GetContext()
  $p = [Web.HttpUtility]::ParseQueryString($ctx.Request.Url.Query)
  $ok = $p['code'] -and $p['state'] -eq $state
  $msg = if ($ok) { 'Готово, окно можно закрыть и вернуться в PowerShell.' } else { 'Доступ не получен — посмотрите сообщение в PowerShell.' }
  $page = [Text.Encoding]::UTF8.GetBytes("<html><head><meta charset='utf-8'></head><body style='font:16px sans-serif;padding:40px'>$msg</body></html>")
  $ctx.Response.ContentType = 'text/html; charset=utf-8'
  $ctx.Response.OutputStream.Write($page, 0, $page.Length)
  $ctx.Response.Close()
} finally { $listener.Stop(); Remove-Item -LiteralPath $urlFile -ErrorAction SilentlyContinue }
if (-not $p['code']) { throw "Google не дал доступ: $($p['error'])" }
if ($p['state'] -ne $state) { throw 'Ответ не от этого запроса (state) — запустите скрипт ещё раз.' }

$tok = Invoke-RestMethod -Method Post -Uri 'https://oauth2.googleapis.com/token' -Body @{
  code = $p['code']; client_id = $c.client_id; client_secret = $c.client_secret
  redirect_uri = $redirect; grant_type = 'authorization_code'; code_verifier = $verifier
}
if (-not $tok.refresh_token) { throw 'Google не выдал refresh-токен — запустите скрипт ещё раз.' }

try {
  $body = '{"dateRanges":[{"startDate":"7daysAgo","endDate":"today"}],"metrics":[{"name":"sessions"}]}'
  Invoke-RestMethod -Method Post -Uri "https://analyticsdata.googleapis.com/v1beta/properties/${PropertyId}:runReport" `
    -Headers @{ Authorization = "Bearer $($tok.access_token)" } -ContentType 'application/json' -Body $body | Out-Null
  Write-Host 'Проверка GA4: доступ к ресурсу есть.'
} catch {
  Write-Warning "Проверка GA4 не прошла ($($_.Exception.Message)). Скорее всего, выбран аккаунт без доступа к ресурсу $PropertyId — запустите скрипт ещё раз."
  exit 1
}

$tok.refresh_token | & $gh secret set GA4_OAUTH_REFRESH_TOKEN --repo $Repo
if ($LASTEXITCODE -ne 0) { throw 'Не удалось записать секрет GA4_OAUTH_REFRESH_TOKEN.' }
($raw -replace '\s+', ' ') | & $gh secret set GA4_OAUTH_CLIENT --repo $Repo
if ($LASTEXITCODE -ne 0) { throw 'Не удалось записать секрет GA4_OAUTH_CLIENT.' }
Write-Host "Секреты GA4_OAUTH_CLIENT и GA4_OAUTH_REFRESH_TOKEN записаны в $Repo."

if (-not $KeepClientFile) {
  Remove-Item -LiteralPath $ClientFile
  Write-Host 'Файл клиента удалён из «Загрузок».'
}
