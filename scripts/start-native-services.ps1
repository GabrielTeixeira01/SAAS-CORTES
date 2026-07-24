$ErrorActionPreference = "Stop"

$nativeRoot = "C:\tmp\clipforge-native"
$postgresData = Join-Path $nativeRoot "postgres-data"
$redisData = Join-Path $nativeRoot "redis"
$minioData = Join-Path $nativeRoot "minio-data"
$redisPort = 6380
$wingetPackages = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages"

New-Item -ItemType Directory -Force -Path $nativeRoot, $redisData, $minioData | Out-Null

function Find-NativeExecutable([string] $name) {
  $command = Get-Command $name -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }

  $match = Get-ChildItem -LiteralPath $wingetPackages -Recurse -File -Filter $name -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($match) { return $match.FullName }

  $programFilesMatch = Get-ChildItem -LiteralPath $env:ProgramFiles -Recurse -File -Filter $name -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($programFilesMatch) { return $programFilesMatch.FullName }

  throw "$name não foi encontrado no PATH, em Program Files ou nos pacotes instalados pelo winget."
}

$redisExe = Find-NativeExecutable "redis-server.exe"
$minioExe = Find-NativeExecutable "minio.exe"
$postgresRoot = Get-ChildItem -LiteralPath "C:\Program Files\PostgreSQL" -Directory |
  Sort-Object Name -Descending | Select-Object -First 1
if (-not $postgresRoot) { throw "PostgreSQL não foi encontrado em C:\Program Files\PostgreSQL." }
$postgresBin = Join-Path $postgresRoot.FullName "bin"
$initdbExe = Join-Path $postgresBin "initdb.exe"
$pgCtlExe = Join-Path $postgresBin "pg_ctl.exe"
$pgIsReadyExe = Join-Path $postgresBin "pg_isready.exe"
$psqlExe = Join-Path $postgresBin "psql.exe"
$createdbExe = Join-Path $postgresBin "createdb.exe"

$passwordFile = Join-Path $nativeRoot "postgres-password.txt"
if (-not (Test-Path (Join-Path $postgresData "PG_VERSION"))) {
  Set-Content -LiteralPath $passwordFile -Value "clipforge" -NoNewline
  & $initdbExe -D $postgresData -U clipforge -A scram-sha-256 --pwfile=$passwordFile --encoding=UTF8 --no-locale
}

& $pgIsReadyExe -h 127.0.0.1 -p 5432 *> $null
if ($LASTEXITCODE -ne 0) {
  & $pgCtlExe -D $postgresData -o "-p 5432 -h 127.0.0.1" -l (Join-Path $nativeRoot "postgres.log") start
}

if (-not (Get-NetTCPConnection -State Listen -LocalPort $redisPort -ErrorAction SilentlyContinue)) {
  Start-Process -FilePath $redisExe `
    -ArgumentList "--bind", "127.0.0.1", "--port", $redisPort, "--protected-mode", "yes", "--dir", $redisData, "--dbfilename", "dump.rdb" `
    -WorkingDirectory $redisData -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $redisData "redis.out.log") `
    -RedirectStandardError (Join-Path $redisData "redis.err.log")
}

if (-not (Get-Process -Name "minio" -ErrorAction SilentlyContinue)) {
  $env:MINIO_ROOT_USER = "clipforge"
  $env:MINIO_ROOT_PASSWORD = "clipforge-secret"
  Start-Process -FilePath $minioExe `
    -ArgumentList "server", $minioData, "--address", "127.0.0.1:9000", "--console-address", "127.0.0.1:9001" `
    -WorkingDirectory $nativeRoot -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $nativeRoot "minio.out.log") `
    -RedirectStandardError (Join-Path $nativeRoot "minio.err.log")
}

Start-Sleep -Seconds 2
$env:PGPASSWORD = "clipforge"
$databaseExists = & $psqlExe -h 127.0.0.1 -p 5432 -U clipforge -d postgres -w -Atc "select 1 from pg_database where datname = 'clipforge'" 2>$null
if ($databaseExists -ne "1") {
  & $createdbExe -h 127.0.0.1 -p 5432 -U clipforge clipforge -w 2>$null
}
Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue

Write-Output "PostgreSQL: 127.0.0.1:5432"
Write-Output "Redis:      127.0.0.1:$redisPort"
Write-Output "MinIO API:  http://127.0.0.1:9000"
Write-Output "MinIO UI:   http://127.0.0.1:9001"
