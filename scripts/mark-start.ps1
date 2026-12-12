$dir = Join-Path $env:USERPROFILE '.local\share\job-agent'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
New-Item -ItemType File -Force -Path (Join-Path $dir 'start-launched') | Out-Null
