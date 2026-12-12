if (Get-Command ego-browser -ErrorAction SilentlyContinue) { exit 0 }
$roots = @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)})
foreach ($root in $roots) {
  if (-not $root) { continue }
  $exe = Join-Path $root 'Citro Labs\ego lite\Application\ego.exe'
  if (Test-Path $exe) { exit 0 }
}
exit 1
