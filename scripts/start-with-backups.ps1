param([switch]$CheckOnly, [switch]$Json)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$directory = if ($env:DB_BACKUP_DIR) { $env:DB_BACKUP_DIR } else { Join-Path $project 'backups/managed' }
if (!(Test-Path -LiteralPath $directory -PathType Container)) {
    throw 'Backup storage directory is missing. Create it and configure its ACL before starting backups.'
}
$storage = Get-Item -LiteralPath $directory
if (!$storage.PSIsContainer -or ($storage.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Backup storage must be a regular directory.'
}
$acl = Get-Acl -LiteralPath $storage.FullName
$current = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted = @($current, 'S-1-5-18', 'S-1-5-32-544')
$rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
$unexpected = @($rules | Where-Object {
    $_.AccessControlType -ne 'Allow' -or $_.IdentityReference.Value -notin $trusted
})
if (!$acl.AreAccessRulesProtected -or $unexpected.Count -or
    $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted -or
    !($rules | Where-Object { $_.IdentityReference.Value -eq $current -and
        ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Modify) -eq
        [Security.AccessControl.FileSystemRights]::Modify })) {
    throw 'Backup storage ACL is not restricted to the current account, SYSTEM and Administrators.'
}
$env:DB_BACKUP_DIR = $storage.FullName
$env:DB_BACKUP_WINDOWS_ACL_VERIFIED = '1'
$installedDump = Join-Path $env:ProgramFiles 'MariaDB 13.0/bin/mariadb-dump.exe'
if (!$env:MARIADB_DUMP_BIN -and (Test-Path -LiteralPath $installedDump)) {
    $env:MARIADB_DUMP_BIN = $installedDump
}
$dump = if ($env:MARIADB_DUMP_BIN) { $env:MARIADB_DUMP_BIN } else { 'mariadb-dump' }
$command = Get-Command $dump -CommandType Application -ErrorAction SilentlyContinue
if (!$command) {
    throw 'Set MARIADB_DUMP_BIN to the path of mariadb-dump.exe.'
}
$env:MARIADB_DUMP_BIN = $command.Source
if ($CheckOnly) {
    if ($Json) {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        @{ directory = $storage.FullName; dump = $command.Source } | ConvertTo-Json -Compress
        return
    }
    Write-Output 'Backup storage ACL and dump executable verified.'
    return
}
Push-Location -LiteralPath $project
try {
    node index.js
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
