# Загружает выгрузку Яндекс Директа («Мастер отчетов», .xlsx) в секрет YANDEX_DIRECT_ROWS репозитория.
# Нужные столбцы отчёта: «Название кампании», «День», «Расход», «Клики» и конверсии по целям
# («Показы» — по желанию). Данные в публичный репозиторий не попадают: только в секрет,
# а оттуда — в зашифрованный файл дашборда. Дни выгрузки заменяются, прошлые месяцы сохраняются.
#
#   powershell -ExecutionPolicy Bypass -File .\scripts\yandex_import.ps1 -File "C:\...\отчет.xlsx"
param(
  [string]$File,
  [string]$Repo = 'bidcrafted-roman/rentacars-dashboard',
  [string]$Currency,
  [string]$OutFile,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'

if (-not $File) {
  $File = Get-ChildItem "$env:USERPROFILE\Downloads\*.xlsx" | Sort-Object LastWriteTime -Descending |
    Select-Object -First 1 -ExpandProperty FullName
  if (-not $File) { throw 'Укажите файл выгрузки: -File "путь\к\отчету.xlsx"' }
}
if (-not $Currency) {
  $cfgPath = Join-Path $PSScriptRoot '..\config.json'
  $Currency = 'KZT'
  if (Test-Path $cfgPath) {
    $cfg = Get-Content -Raw -Encoding UTF8 $cfgPath | ConvertFrom-Json
    if ($cfg.yandex.currency) { $Currency = $cfg.yandex.currency }
  }
}

# --- чтение первого листа xlsx (zip + XML), без Excel и Python ---
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path $File).Path)
function Read-ZipXml([string]$name) {
  $e = $zip.GetEntry($name); if (-not $e) { return $null }
  $r = New-Object IO.StreamReader($e.Open(), [Text.Encoding]::UTF8)
  try { [xml]$r.ReadToEnd() } finally { $r.Close() }
}
try {
  $strings = @()
  $sx = Read-ZipXml 'xl/sharedStrings.xml'
  if ($sx) { foreach ($si in $sx.sst.si) { $strings += (($si.SelectNodes('.//*[local-name()="t"]') | ForEach-Object { $_.InnerText }) -join '') } }
  $sheet = Read-ZipXml 'xl/worksheets/sheet1.xml'
} finally { $zip.Dispose() }
if (-not $sheet) { throw 'В файле нет листа с данными' }

function Get-ColIndex([string]$ref) {
  $n = 0; foreach ($ch in ($ref -replace '\d', '').ToCharArray()) { $n = $n * 26 + ([int][char]$ch - 64) }; $n - 1
}
$table = @()
foreach ($row in $sheet.worksheet.sheetData.row) {
  $vals = @{}; $max = -1
  foreach ($c in $row.c) {
    $i = Get-ColIndex $c.r; if ($i -gt $max) { $max = $i }
    $v = $c.v
    if ($c.t -eq 's') { $v = $strings[[int]$v] } elseif ($c.t -eq 'inlineStr') { $v = $c.is.InnerText }
    $vals[$i] = [string]$v
  }
  $arr = New-Object string[] ($max + 1)
  foreach ($k in $vals.Keys) { $arr[$k] = $vals[$k] }
  $table += ,$arr
}

# --- заголовок, период и столбцы ---
$from = $null; $to = $null; $hi = -1
for ($i = 0; $i -lt $table.Count; $i++) {
  $first = [string]$table[$i][0]
  if ($first -match 'Период:\s*(\d{2})\.(\d{2})\.(\d{4})\s*-\s*(\d{2})\.(\d{2})\.(\d{4})') {
    $from = "$($Matches[3])-$($Matches[2])-$($Matches[1])"; $to = "$($Matches[6])-$($Matches[5])-$($Matches[4])"
  }
  if ($table[$i] -contains 'День' -and ($table[$i] | Where-Object { $_ -like 'Название кампании*' })) { $hi = $i; break }
}
if ($hi -lt 0) { throw 'Не найдена строка заголовков («Название кампании», «День»). Нужен отчёт с разбивкой по дням.' }
$head = $table[$hi]
function Find-Col([string]$pattern) { for ($k = 0; $k -lt $head.Count; $k++) { if ([string]$head[$k] -like $pattern) { return $k } }; -1 }
$cName = Find-Col 'Название кампании*'; $cDay = Find-Col 'День'; $cSpend = Find-Col 'Расход*'
$cClicks = Find-Col 'Клики*'; $cImpr = Find-Col 'Показы*'
if ($cSpend -lt 0 -or $cClicks -lt 0) { throw 'Нет столбцов «Расход» или «Клики»' }
$goalCols = @{}
for ($k = 0; $k -lt $head.Count; $k++) {
  if ([string]$head[$k] -match '^Конверсии\s*/\s*(.+?)\s*№\s*\d+\s*$') { $goalCols[$k] = $Matches[1].Trim() }
}
function Get-Num($v) {
  $s = ([string]$v).Trim() -replace '\s', '' -replace ',', '.'
  if ($s -eq '' -or $s -eq '-') { return 0 }
  [double]::Parse($s, [Globalization.CultureInfo]::InvariantCulture)
}

# --- строки ---
$rows = @(); $sumSp = 0; $sumCl = 0
for ($i = $hi + 1; $i -lt $table.Count; $i++) {
  $r = $table[$i]
  $day = [string]$r[$cDay]
  if ($day -notmatch '^(\d{2})\.(\d{2})\.(\d{4})$') { continue }  # «Итого» и пустые строки
  $d = "$($Matches[3])-$($Matches[2])-$($Matches[1])"
  $g = [ordered]@{}
  foreach ($k in $goalCols.Keys) { $n = Get-Num $r[$k]; if ($n) { $g[$goalCols[$k]] = $n } }
  $sp = Get-Num $r[$cSpend]; $cl = Get-Num $r[$cClicks]
  $o = [ordered]@{ d = $d; c = [string]$r[$cName]; sp = $sp; cl = $cl }
  if ($cImpr -ge 0) { $o.im = Get-Num $r[$cImpr] }
  if ($g.Count) { $o.g = $g }
  $rows += $o; $sumSp += $sp; $sumCl += $cl
}
if (-not $rows.Count) { throw 'В выгрузке нет строк по дням' }
if (-not $from) { $from = ($rows | ForEach-Object { $_.d } | Sort-Object | Select-Object -First 1) }
if (-not $to) { $to = ($rows | ForEach-Object { $_.d } | Sort-Object | Select-Object -Last 1) }

$payload = [ordered]@{ source = 'yandex_direct_report'; currency = $Currency; from = $from; to = $to; rows = $rows }
$json = $payload | ConvertTo-Json -Depth 6 -Compress
$bytes = [Text.Encoding]::UTF8.GetByteCount($json)
Write-Host ("Выгрузка: {0} … {1}, строк {2}, кампаний {3}, расход {4:N0} {5}, клики {6:N0}, размер {7:N0} байт" -f `
  $from, $to, $rows.Count, (($rows | ForEach-Object { $_.c } | Sort-Object -Unique).Count), $sumSp, $Currency, $sumCl, $bytes)
if ($bytes -gt 47000) { throw 'Выгрузка больше лимита секрета GitHub (48 КБ) — выгрузите период покороче (например, один месяц).' }
if ($OutFile) { [IO.File]::WriteAllText($OutFile, $json, (New-Object Text.UTF8Encoding $false)); Write-Host "JSON сохранён в $OutFile" }
if ($DryRun) { Write-Host 'Проверка без записи (-DryRun) — секрет не изменён.'; return }

$gh = (Get-Command gh -ErrorAction SilentlyContinue).Source
if (-not $gh) { $gh = 'C:\Program Files\GitHub CLI\gh.exe' }
if (-not (Test-Path $gh)) { throw 'Не найден GitHub CLI (gh)' }
# PowerShell 5.1 при передаче по конвейеру портит кириллицу (или добавляет BOM) — отдаём gh файл как stdin
$tmp = [IO.Path]::GetTempFileName()
try {
  [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding $false))
  $p = Start-Process -FilePath $gh -ArgumentList @('secret', 'set', 'YANDEX_DIRECT_ROWS', '--repo', $Repo) `
    -RedirectStandardInput $tmp -NoNewWindow -Wait -PassThru
  if ($p.ExitCode) { throw 'Не удалось записать секрет YANDEX_DIRECT_ROWS' }
} finally { Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue }
Write-Host 'Секрет YANDEX_DIRECT_ROWS записан. Данные появятся в дашборде после следующего обновления.'
