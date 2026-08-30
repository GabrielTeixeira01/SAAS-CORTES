$ErrorActionPreference = "Stop"

$nativeRoot = "C:\tmp\clipforge-native"
$postgresData = Join-Path $nativeRoot "postgres-data"
$postgresRoot = Get-ChildItem -LiteralPath "C:\Program Files\PostgreSQL" -Directory |
  Sort-Object Name -Descending | Select-Object -First 1
if ($postgresRoot) {
  $pgCtlExe = Join-Path $postgresRoot.FullName "bin\pg_ctl.exe"
  & $pgCtlExe -D $postgresData stop -m fast *> $null
}

$nativeProcesses = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
  Where-Object {
    ($_.Name -in @("redis-server.exe", "minio.exe")) -and
    $_.CommandLine -like "*$nativeRoot*"
  }
foreach ($nativeProcess in $nativeProcesses) {
  Stop-Process -Id $nativeProcess.ProcessId -Force
}

Write-Output "Serviços nativos do ClipForge encerrados. Os dados permanecem em $nativeRoot."
