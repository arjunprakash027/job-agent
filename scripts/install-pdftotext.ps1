$ErrorActionPreference = 'Stop'

$version = '26.09.0-0'
$url = "https://github.com/oschwartz10612/poppler-windows/releases/download/v$version/Release-$version.zip"
$dest = Join-Path $env:USERPROFILE '.local\share\poppler'
$bin = Join-Path $env:USERPROFILE '.local\bin'
$zip = Join-Path $env:TEMP "poppler-$version.zip"

New-Item -ItemType Directory -Force -Path $dest, $bin | Out-Null

if (-not (Get-ChildItem $dest -Recurse -Filter pdftotext.exe -ErrorAction SilentlyContinue | Select-Object -First 1)) {
  Invoke-WebRequest -Uri $url -OutFile $zip
  Expand-Archive -Force -Path $zip -DestinationPath $dest
}

$exe = Get-ChildItem $dest -Recurse -Filter pdftotext.exe | Select-Object -First 1
if (-not $exe) {
  throw "pdftotext.exe was not found after extracting $url"
}

$shim = Join-Path $bin 'pdftotext.cmd'
@(
  '@echo off',
  "`"$($exe.FullName)`" %*"
) | Set-Content -Path $shim -Encoding ascii

& $exe.FullName -v
if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne $null) {
  throw "pdftotext -v failed with exit $LASTEXITCODE"
}
Write-Output "pdftotext ready: $($exe.FullName)"
