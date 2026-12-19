# Локальный OCR через Windows.Media.Ocr (нужен языковой пакет распознавания).
# Для каждого PNG в папке пишет рядом .txt с распознанным текстом.
# Запуск: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\win-ocr.ps1 -Dir <папка> -Lang ru

param(
  [Parameter(Mandatory = $true)][string]$Dir,
  [string]$Lang = 'ru'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null

[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime] | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

$language = [Windows.Globalization.Language]::new($Lang)
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
if ($null -eq $engine) {
  Write-Error "Нет OCR-движка для языка '$Lang'. Установите языковой пакет распознавания."
  exit 2
}

$utf8 = New-Object System.Text.UTF8Encoding($false)
$pngs = Get-ChildItem -Path $Dir -Filter 'p*.png' | Sort-Object Name
$done = 0

foreach ($png in $pngs) {
  $outFile = [System.IO.Path]::ChangeExtension($png.FullName, '.txt')
  if (Test-Path -LiteralPath $outFile) { continue }

  $storageFile = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($png.FullName)) ([Windows.Storage.StorageFile])
  $stream = Await ($storageFile.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($line in $result.Lines) { $lines.Add($line.Text) }
    [System.IO.File]::WriteAllText($outFile, ($lines -join "`n"), $utf8)
  }
  catch {
    [System.IO.File]::WriteAllText($outFile, '', $utf8)
    Write-Warning ("Не удалось распознать {0}: {1}" -f $png.Name, $_.Exception.Message)
  }
  finally {
    if ($null -ne $stream) { $stream.Dispose() }
  }

  $done++
}

Write-Output ("OCR Windows: обработано страниц: {0} (язык {1})" -f $done, $Lang)
