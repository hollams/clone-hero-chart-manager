# Finishes the app install where npm can't on Node 26:
# downloads Electron and the Electron build of SQLite and unpacks them with
# Windows' own curl and tar. Everything is logged to fix-install.log.
$ErrorActionPreference = 'Continue'
$app = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $app
Start-Transcript -Path (Join-Path $app 'fix-install.log') -Force | Out-Null

"--- versions"
node -v
npm -v
where.exe curl.exe tar.exe

$ev = (Get-Content 'node_modules\electron\package.json' -Raw | ConvertFrom-Json).version
"Electron version wanted: $ev"

"--- Electron"
$dist = 'node_modules\electron\dist'
if (Test-Path $dist) { Remove-Item $dist -Recurse -Force }
New-Item -ItemType Directory $dist | Out-Null
$zip = Join-Path $env:TEMP "electron-v$ev-win32-x64.zip"
curl.exe -L --fail -o $zip "https://github.com/electron/electron/releases/download/v$ev/electron-v$ev-win32-x64.zip"
"curl exit: $LASTEXITCODE"
if (Test-Path $zip) { "zip size: $((Get-Item $zip).Length)" }
tar.exe -xf $zip -C $dist
"tar exit: $LASTEXITCODE"
Set-Content 'node_modules\electron\path.txt' 'electron.exe' -NoNewline
"files in dist: $((Get-ChildItem $dist).Count)"
"electron.exe present: $(Test-Path "$dist\electron.exe")"
Start-Sleep -Seconds 5
"electron.exe still present after 5s: $(Test-Path "$dist\electron.exe")"

"--- SQLite for Electron"
$sq = Join-Path $env:TEMP 'better-sqlite3-electron.tar.gz'
curl.exe -L --fail -o $sq "https://github.com/WiseLibs/better-sqlite3/releases/download/v12.4.1/better-sqlite3-v12.4.1-electron-v130-win32-x64.tar.gz"
"curl exit: $LASTEXITCODE"
tar.exe -xzf $sq -C 'node_modules\better-sqlite3'
"tar exit: $LASTEXITCODE"
"sqlite binding present: $(Test-Path 'node_modules\better-sqlite3\build\Release\better_sqlite3.node')"

"--- done"
Stop-Transcript | Out-Null
