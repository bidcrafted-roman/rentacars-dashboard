# Получает OAuth-токен Яндекс Директа и сохраняет его в секрет YANDEX_DIRECT_TOKEN репозитория.
# Токен вводится скрытно и сразу уходит в gh secret set — на экран и в файлы не выводится.
#
# Нужно заранее: приложение на oauth.yandex.ru с доступом «Использование API Яндекс Директа»
# и Redirect URI https://oauth.yandex.ru/verification_code; одобренная заявка на доступ к API в Директе.
#
#   powershell -ExecutionPolicy Bypass -File .\scripts\yandex_oauth_setup.ps1 -ClientId <ClientID приложения>
param(
  [Parameter(Mandatory)][string]$ClientId,
  [string]$Repo = 'bidcrafted-roman/rentacars-dashboard',
  [string]$Login,
  [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# Windows PowerShell 5.1 читает ответ Директа как Latin-1 — возвращаем кириллицу
function Repair-Text([string]$s) {
  if ($s -and $s -notmatch '[^\u0000-ÿ]' -and $s -match '[ÐÑ]') {
    return [Text.Encoding]::UTF8.GetString([Text.Encoding]::GetEncoding(28591).GetBytes($s))
  }
  $s
}

if (-not $Login) {
  $cfgPath = Join-Path $PSScriptRoot '..\config.json'
  if (Test-Path $cfgPath) { $Login = (Get-Content -Raw -Encoding UTF8 $cfgPath | ConvertFrom-Json).yandex.client_login }
}
$gh = (Get-Command gh -ErrorAction SilentlyContinue).Source
if (-not $gh) { $gh = 'C:\Program Files\GitHub CLI\gh.exe' }
if (-not (Test-Path $gh)) { throw 'Не найден GitHub CLI (gh)' }

$url = "https://oauth.yandex.ru/authorize?response_type=token&client_id=$([Uri]::EscapeDataString($ClientId))&force_confirm=yes"
if ($Login) { $url += "&login_hint=$([Uri]::EscapeDataString($Login))" }
$urlFile = Join-Path $env:TEMP 'rentacars_yandex_oauth_url.txt'
Set-Content -LiteralPath $urlFile -Value $url -Encoding ASCII
Write-Host ''
Write-Host "1. Откройте ссылку (сохранена в $urlFile) и войдите в аккаунт Яндекса с доступом к Директу$(if ($Login) { " ($Login)" })."
Write-Host '2. Нажмите «Разрешить» — Яндекс покажет токен. Скопируйте его.'
Write-Host '3. Вставьте токен сюда (символы не отображаются) и нажмите Enter.'
if (-not $NoBrowser) { try { Start-Process $url } catch { } }

$sec = Read-Host -AsSecureString 'Токен'
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
Remove-Item -LiteralPath $urlFile -ErrorAction SilentlyContinue
if ($token.Length -lt 20) { throw 'Токен не введён' }

# проверка: список кампаний аккаунта
$headers = @{ Authorization = "Bearer $token"; 'Accept-Language' = 'ru' }
if ($Login) { $headers['Client-Login'] = $Login }
$body = '{"method":"get","params":{"SelectionCriteria":{},"FieldNames":["Id","Name"]}}'
$save = $true
try {
  $r = Invoke-RestMethod -Method Post -Uri 'https://api.direct.yandex.com/json/v5/campaigns' -Headers $headers `
    -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ContentType 'application/json; charset=utf-8'
  if ($r.error) {
    $code = [int]$r.error.error_code
    Write-Warning "Директ ответил: $(Repair-Text $r.error.error_string) $(Repair-Text $r.error.error_detail) (код $code)"
    if ($code -in 52, 53, 54) { $save = $false }  # токен недействителен или нет доступа к аккаунту
    elseif ($code -eq 58) { Write-Host 'Заявка на доступ к API ещё не одобрена — токен сохраню, данные пойдут после одобрения.' }
  } else {
    Write-Host "Проверка Директа: доступ есть, кампаний в аккаунте — $(@($r.result.Campaigns).Count)."
  }
} catch {
  $err = $null
  try { $err = ($_.ErrorDetails.Message | ConvertFrom-Json).error } catch { }
  if ($err -and [int]$err.error_code -eq 58) {
    Write-Host 'Заявка на доступ к API ещё не одобрена — токен сохраню, данные пойдут после одобрения.'
  } else {
    Write-Warning "Проверка не прошла: $(if ($err) { "$(Repair-Text $err.error_string) $(Repair-Text $err.error_detail) (код $($err.error_code))" } else { $_.Exception.Message })"
    $save = $false
  }
}
if (-not $save) { throw 'Токен не сохранён. Проверьте аккаунт Яндекса и доступ к Директу и запустите скрипт ещё раз.' }

$token | & $gh secret set YANDEX_DIRECT_TOKEN --repo $Repo
if ($LASTEXITCODE) { throw 'Не удалось записать секрет YANDEX_DIRECT_TOKEN' }
$token = $null
Write-Host 'Секрет YANDEX_DIRECT_TOKEN записан. Токен Яндекса действует около года — потом запустите скрипт снова.'
