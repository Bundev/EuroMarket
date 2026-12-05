#Requires -Version 5.1
#Requires -PSEdition Desktop
<#
.SYNOPSIS
    Rotate EuroMarket credentials with EuroMarket stopped.
.DESCRIPTION
    Runs as PC outside the sandbox. Enter the MariaDB root password at the
    masked prompt. Use -RecoveryPath to finish an interrupted rotation.
    The script does not start the site, change existing ACLs or run migrations.
#>
[CmdletBinding()]
param([string]$RecoveryPath)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security

$project = 'D:\Projects\EuroMarket'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($identity.Name -ne 'DESKTOP-I20ERAH\PC' -or
    [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)) -ine $project) {
    throw 'Run from the EuroMarket scripts directory as DESKTOP-I20ERAH\PC.'
}
$trusted = @($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544')
$sections = [Security.AccessControl.AccessControlSections]'Owner,Group,Access'
$utf8 = [Text.UTF8Encoding]::new($false)
$envFile = Join-Path $project '.env'
$helper = Join-Path $PSScriptRoot 'rotate-secrets-db.js'
$profileDirectory = [IO.Path]::GetFullPath($env:LOCALAPPDATA).TrimEnd('\')
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser

function Get-PrivateAcl([string]$path, [bool]$directory = $false, [bool]$allowInherited = $false) {
    $item = Get-Item -LiteralPath $path -Force
    if ([bool]$item.PSIsContainer -ne $directory -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) {
        throw 'UNSAFE_SECRET_PATH'
    }
    $acl = Get-Acl -LiteralPath $path
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if ((!$allowInherited -and !$acl.AreAccessRulesProtected) -or
        $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted -or
        $rules.Count -ne $trusted.Count -or @($rules | Where-Object {
            (!$allowInherited -and $_.IsInherited) -or $_.IdentityReference.Value -notin $trusted -or
            $_.AccessControlType -ne 'Allow' -or $_.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl
        }).Count) {
        throw 'UNSAFE_SECRET_ACL'
    }
    return $acl
}

function Assert-SiteStopped {
    # Query all listeners so an inability to query the system is also a blocker.
    if (@(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 3000).Count) {
        throw 'STOP_EUROMARKET_FIRST'
    }
}

function Get-EnvContents { return [Convert]::ToBase64String([IO.File]::ReadAllBytes($envFile)) }

function Write-PrivateFile([string]$path, [byte[]]$bytes, [Security.AccessControl.FileSecurity]$acl) {
    $file = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write,
        [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $acl)
    try {
        $file.Write($bytes, 0, $bytes.Length)
        $file.Flush($true)
    } finally { $file.Dispose() }
}

function Read-Snapshot([string]$path) {
    if ((Split-Path -Parent $path) -ine $profileDirectory -or
        (Split-Path -Leaf $path) -notmatch '^EuroMarket-SecretRotation-[0-9a-f]{32}\.dpapi$') {
        throw 'INVALID_RECOVERY_PATH'
    }
    Get-PrivateAcl $path | Out-Null
    if ((Get-Item -LiteralPath $path).Length -gt 3000000) { throw 'INVALID_RECOVERY_SIZE' }
    $clear = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path), $null, $scope)
    try {
        $record = $utf8.GetString($clear) | ConvertFrom-Json
        if ($record.Version -ne 1 -or $record.Project -ine $project -or $record.OperatorSid -ne $identity.User.Value) {
            throw 'INVALID_RECOVERY_SNAPSHOT'
        }
        return $record
    } finally { [Array]::Clear($clear, 0, $clear.Length) }
}

function Save-Snapshot([string]$path, $record, [Security.AccessControl.FileSecurity]$acl) {
    $clear = $utf8.GetBytes(($record | ConvertTo-Json -Compress))
    try {
        $cipher = [Security.Cryptography.ProtectedData]::Protect($clear, $null, $scope)
        Write-PrivateFile $path $cipher $acl
        $reopened = Read-Snapshot $path
        if ($reopened.Original -cne $record.Original -or $reopened.Desired -cne $record.Desired -or
            $reopened.Acl -cne $record.Acl) { throw 'RECOVERY_SNAPSHOT_VERIFICATION_FAILED' }
    } finally { [Array]::Clear($clear, 0, $clear.Length) }
}

function Invoke-DbHelper([string]$task, [string]$original, [string]$desired, [Security.SecureString]$rootPassword) {
    $launch = [Diagnostics.ProcessStartInfo]::new()
    $launch.FileName = (Get-Command node.exe -CommandType Application).Source
    $launch.Arguments = '"' + $helper + '"'
    $launch.WorkingDirectory = $project
    $launch.UseShellExecute = $false
    $launch.CreateNoWindow = $true
    $launch.RedirectStandardInput = $true
    $launch.RedirectStandardOutput = $true
    $launch.RedirectStandardError = $true
    foreach ($name in @('NODE_OPTIONS','NODE_PATH','NODE_DEBUG','NODE_DEBUG_NATIVE','MYSQL_PWD',
        'DB_PASSWORD','DB_MIGRATION_PASSWORD','SESSION_SECRET')) {
        $launch.EnvironmentVariables.Remove($name)
    }
    $payload = @{ task=$task; original=$original; desired=$desired }
    $bstr = [IntPtr]::Zero
    try {
        if ($null -ne $rootPassword) {
            $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($rootPassword)
            $payload.rootPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
        }
        $encoded = $utf8.GetBytes(($payload | ConvertTo-Json -Compress))
    } finally {
        $payload.Remove('rootPassword')
        if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $launch
    try {
        if (!$process.Start()) { throw 'DATABASE_HELPER_START_FAILED' }
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        $process.StandardInput.BaseStream.Write($encoded, 0, $encoded.Length)
        $process.StandardInput.Close()
        if (!$process.WaitForExit(120000)) {
            $process.Kill()
            if (!$process.WaitForExit(5000)) { throw 'DATABASE_HELPER_STILL_RUNNING' }
            throw 'DATABASE_HELPER_TIMEOUT'
        }
        # Prepare returns staged secrets on this private pipe. Never print child streams.
        $result = $stdout.GetAwaiter().GetResult() | ConvertFrom-Json
        $null = $stderr.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0 -or !$result.ok) {
            if ('code' -in $result.PSObject.Properties.Name -and $result.code -match '^[A-Z][A-Z0-9_]{2,60}$') {
                throw $result.code
            }
            throw 'DATABASE_HELPER_FAILED'
        }
        return $result
    } finally {
        $process.Dispose()
        [Array]::Clear($encoded, 0, $encoded.Length)
    }
}

function Get-AclSignature([Security.AccessControl.FileSecurity]$acl) {
    # ReplaceFile may set this bookkeeping bit without changing the protected DACL.
    $raw = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorSddlForm($sections))
    $bookkeeping = [int][Security.AccessControl.ControlFlags]::DiscretionaryAclAutoInherited
    $raw.SetFlags([Security.AccessControl.ControlFlags]([int]$raw.ControlFlags -band (-bnot $bookkeeping)))
    return $raw.GetSddlForm($sections)
}

function Assert-EnvMatches($record) {
    $acl = Get-PrivateAcl $envFile
    if ((Get-AclSignature $acl) -cne $record.Acl) { throw 'ENV_ACL_CHANGED' }
    $contents = Get-EnvContents
    if ($contents -cne $record.Original -and $contents -cne $record.Desired) { throw 'ENV_CONTENT_CHANGED' }
    return $acl
}

function Complete-Rotation($record, [Security.SecureString]$rootPassword) {
    Assert-SiteStopped
    $acl = Assert-EnvMatches $record
    $staged = $null
    $bytes = $null
    try {
        if ((Get-EnvContents) -cne $record.Desired) {
            $staged = Join-Path $project ('.env.rotation-' + [guid]::NewGuid().ToString('N') + '.tmp')
            $bytes = [Convert]::FromBase64String($record.Desired)
            Write-PrivateFile $staged $bytes $acl
            if ((Get-AclSignature (Get-PrivateAcl $staged)) -cne $record.Acl) {
                throw 'STAGED_ENV_ACL_MISMATCH'
            }
        }
        Assert-EnvMatches $record | Out-Null
        Invoke-DbHelper 'converge' $record.Original $record.Desired $rootPassword | Out-Null
        Assert-SiteStopped
        Assert-EnvMatches $record | Out-Null
        if ($staged) { [IO.File]::Replace($staged, $envFile, [NullString]::Value, $false) }
        Assert-EnvMatches $record | Out-Null
        $installed = Get-EnvContents
        if ($installed -cne $record.Desired) { throw 'ENV_INSTALL_VERIFICATION_FAILED' }
        Invoke-DbHelper 'verify' $record.Original $installed $null | Out-Null
        Assert-EnvMatches $record | Out-Null
        if ((Get-EnvContents) -cne $record.Desired) { throw 'ENV_INSTALL_VERIFICATION_FAILED' }
    } finally {
        if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
        if ($staged -and [IO.File]::Exists($staged)) { [IO.File]::Delete($staged) }
    }
}

function Get-SafeError($failure) {
    $message = $failure.Exception.Message
    if ($message -match '^[A-Z][A-Z0-9_]{2,60}$') { return $message }
    return 'ROTATION_IO_OR_VALIDATION_FAILED'
}

$mutex = [Threading.Mutex]::new($false, 'Local\EuroMarket-SecretRotation')
$locked = $false
$root = $null
$recovery = $null
$phase = 'preflight'
try {
    try { $locked = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'ROTATION_ALREADY_RUNNING' }
    Assert-SiteStopped
    foreach ($name in @('DB_PASSWORD','DB_MIGRATION_PASSWORD','SESSION_SECRET')) {
        if ([Environment]::GetEnvironmentVariable($name, 'Process')) { throw 'USE_CLEAN_POWERSHELL_ENVIRONMENT' }
    }
    foreach ($directory in @($project, $PSScriptRoot, (Join-Path $project 'node_modules'))) {
        Get-PrivateAcl $directory $true | Out-Null
    }
    Get-PrivateAcl $helper $false $true | Out-Null
    $originalAcl = Get-PrivateAcl $envFile
    if ($RecoveryPath) {
        if (![IO.Path]::IsPathRooted($RecoveryPath)) { throw 'ABSOLUTE_RECOVERY_PATH_REQUIRED' }
        $candidate = [IO.Path]::GetFullPath($RecoveryPath)
        $record = Read-Snapshot $candidate
        Assert-EnvMatches $record | Out-Null
        $recovery = $candidate
    }

    $root = Read-Host 'MariaDB root password (localhost only)' -AsSecureString
    if (!$root -or !$root.Length) { throw 'ROOT_PASSWORD_REQUIRED' }
    if (!$RecoveryPath) {
        $phase = 'database preflight'
        $original = Get-EnvContents
        $prepared = Invoke-DbHelper 'prepare' $original '' $root
        $record = [pscustomobject]@{
            Version=1; Project=$project; OperatorSid=$identity.User.Value
            Acl=(Get-AclSignature $originalAcl)
            Original=$original; Desired=$prepared.desired
        }
        Assert-EnvMatches $record | Out-Null
        $phase = 'encrypted recovery snapshot'
        $candidate = Join-Path $profileDirectory ('EuroMarket-SecretRotation-' + [guid]::NewGuid().ToString('N') + '.dpapi')
        Save-Snapshot $candidate $record $originalAcl
        $recovery = $candidate
    }
    Write-Host "Encrypted recovery snapshot: $recovery"
    $phase = 'synchronization'
    try {
        Complete-Rotation $record $root
    } catch {
        $first = Get-SafeError $_
        if ($first -eq 'DATABASE_HELPER_STILL_RUNNING') { throw }
        Write-Warning "Synchronization stopped ($first). Checking whether the same rotation can be completed safely."
        Complete-Rotation $record $root
    }
    Write-Host 'Both MariaDB accounts and the installed .env were verified. Existing sessions require sign-in again.'
    Write-Host 'EuroMarket remains stopped. Start it under PC using scripts\start-with-backups.ps1.'
} catch {
    $code = Get-SafeError $_
    Write-Warning "Rotation failed during $phase ($code). Keep EuroMarket stopped if synchronization had begun."
    if ($recovery) { Write-Warning "After addressing the error, resume with -RecoveryPath '$recovery'." }
    exit 1
} finally {
    if ($root) { $root.Dispose() }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
