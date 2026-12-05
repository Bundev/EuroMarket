#Requires -Version 5.1
#Requires -PSEdition Desktop
<#
.SYNOPSIS
    Back up, harden or restore Windows ACLs for the EuroMarket runtime.
.DESCRIPTION
    Run from an elevated Windows PowerShell session outside the Codex sandbox.
    Preview writes only to stdout. Apply and Restore record the previous owners
    and ACLs in a private folder under LOCALAPPDATA before updating any entry.
    Neither mode starts the app, contacts MariaDB or reads configuration values.
#>
[CmdletBinding()]
param(
    [ValidateSet('Preview', 'Apply', 'Restore')]
    [string]$Mode = 'Preview',

    [string]$SnapshotPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$operator = [Security.Principal.WindowsIdentity]::GetCurrent()
if (!([Security.Principal.WindowsPrincipal]::new($operator)).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this script in Windows PowerShell opened with Run as administrator.'
}
if (($Mode -eq 'Restore') -ne [bool]$SnapshotPath) {
    throw '-SnapshotPath is required only with -Mode Restore.'
}

$projectRoot = 'D:\Projects\EuroMarket'
if ([IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)) -ine $projectRoot) {
    throw 'This script must be run from the EuroMarket scripts directory.'
}

$pc = [Security.Principal.NTAccount]::new('DESKTOP-I20ERAH\PC').Translate(
    [Security.Principal.SecurityIdentifier])
$trusted = @($pc.Value, 'S-1-5-18', 'S-1-5-32-544')
$runtimeDirs = @('.storage', 'backups', 'config', 'controllers', 'database', 'locales',
    'middleware', 'models', 'node_modules', 'public', 'routes', 'scripts', 'services',
    'tests', 'uploads', 'views')
$rootFilePattern = '^(?:\.env(?:\.[^\\/]+)?|package(?:-lock)?\.json|[^\\/]+\.(?:js|mjs|cjs|ps1|psd1|psm1|cmd|bat|ya?ml|ini|pem|key|pfx|p12))$'

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class EuroMarketAclNative {
    const uint OpenExisting = 3, ShareReadWrite = 3;
    const uint Directory = 0x10, ReparsePoint = 0x400;
    const uint BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;
    const uint ReadControlAndAttributes = 0x00020080, OwnerAndDacl = 5;

    [StructLayout(LayoutKind.Sequential)]
    struct FileInfo {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint Volume, SizeHigh, SizeLow, Links, IdHigh, IdLow;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct TokenPrivileges {
        public uint Count, LuidLow;
        public int LuidHigh;
        public uint Attributes;
    }

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr sd,
        uint disposition, uint flags, IntPtr templateHandle);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint size, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfo info);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool SetFileSecurityW(string path, uint flags, byte[] sd);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool GetKernelObjectSecurity(SafeFileHandle file, uint flags, byte[] sd, uint size, out uint needed);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool LookupPrivilegeValueW(string system, string name, out long luid);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool AdjustTokenPrivileges(IntPtr token, bool disable, ref TokenPrivileges state,
        uint length, IntPtr previous, IntPtr needed);

    public sealed class Entry {
        public string Id, Sddl;
        public bool Directory;
    }

    static Win32Exception Error() { return new Win32Exception(Marshal.GetLastWin32Error()); }

    public static void EnableRestorePrivilege() {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), 0x28, out token)) throw Error();
        try {
            long luid;
            if (!LookupPrivilegeValueW(null, "SeRestorePrivilege", out luid)) throw Error();
            var state = new TokenPrivileges { Count=1, LuidLow=(uint)luid, LuidHigh=(int)(luid >> 32), Attributes=2 };
            bool adjusted = AdjustTokenPrivileges(token, false, ref state, 0, IntPtr.Zero, IntPtr.Zero);
            int status = Marshal.GetLastWin32Error();
            if (!adjusted || status != 0) throw new Win32Exception(status);
        } finally { CloseHandle(token); }
    }

    static SafeFileHandle Open(string path, out FileInfo info) {
        var file = CreateFileW(path, ReadControlAndAttributes, ShareReadWrite, IntPtr.Zero, OpenExisting,
                               BackupSemantics | OpenReparsePoint, IntPtr.Zero);
        if (file.IsInvalid) { var error = Error(); file.Dispose(); throw error; }
        try {
            if (!GetFileInformationByHandle(file, out info)) throw Error();
            if ((info.Attributes & ReparsePoint) != 0 || ((info.Attributes & Directory) == 0 && info.Links != 1))
                throw new IOException("Reparse points and files with multiple hard links are outside scope.");
            var buffer = new StringBuilder(32768);
            uint size = GetFinalPathNameByHandleW(file, buffer, (uint)buffer.Capacity, 0);
            if (size == 0) throw Error();
            if (size >= buffer.Capacity ||
                !String.Equals(buffer.ToString(), @"\\?\" + path, StringComparison.OrdinalIgnoreCase))
                throw new IOException("The opened object resolves to a different path.");
            return file;
        } catch { file.Dispose(); throw; }
    }

    static Entry Read(SafeFileHandle file, FileInfo info) {
        uint needed;
        if (!GetKernelObjectSecurity(file, OwnerAndDacl, null, 0, out needed) && Marshal.GetLastWin32Error() != 122)
            throw Error();
        var bytes = new byte[needed];
        if (!GetKernelObjectSecurity(file, OwnerAndDacl, bytes, needed, out needed)) throw Error();
        var sd = new RawSecurityDescriptor(bytes, 0);
        return new Entry { Id=String.Format("{0:X8}:{1:X8}{2:X8}", info.Volume, info.IdHigh, info.IdLow),
            Sddl=sd.GetSddlForm(AccessControlSections.Owner | AccessControlSections.Access),
            Directory=(info.Attributes & Directory) != 0 };
    }

    public static Entry Inspect(string path) {
        FileInfo info;
        using (var file = Open(path, out info)) return Read(file, info);
    }

    // SetFileSecurityW applies the DACL only to this object, without propagating to children.
    public static Entry Set(string path, string expectedId, string expectedSddl, string desiredSddl) {
        FileInfo info;
        using (var file = Open(path, out info)) {
            var previous = Read(file, info);
            if (previous.Id != expectedId || previous.Sddl != expectedSddl)
                throw new IOException("The object or its ACL changed after preflight.");
            var before = new RawSecurityDescriptor(previous.Sddl);
            var desired = new RawSecurityDescriptor(desiredSddl);
            var bytes = new byte[desired.BinaryLength];
            desired.GetBinaryForm(bytes, 0);
            uint fields = before.Owner.Equals(desired.Owner) ? 4u : OwnerAndDacl;
            if (!SetFileSecurityW(path, fields, bytes)) throw Error();
            return Read(file, info);
        }
    }
}
'@

function Get-ProjectPath([string]$relative) {
    if ($relative -eq '.') {
        return $projectRoot
    }
    if ([string]::IsNullOrWhiteSpace($relative) -or [IO.Path]::IsPathRooted($relative) -or
        $relative -match '[:/]' -or @($relative.Split('\') | Where-Object {$_ -in '', '.', '..' -or $_ -match '[. ]$'}).Count) {
        throw 'Invalid project-relative path.'
    }
    $parts = $relative.Split('\')
    if ($parts[0] -notin $runtimeDirs -and ($parts.Count -ne 1 -or $relative -notmatch $rootFilePattern)) {
        throw 'Path is outside the configured runtime and backup scope.'
    }
    $path = [IO.Path]::GetFullPath((Join-Path $projectRoot $relative))
    if (!$path.StartsWith($projectRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Path escapes the EuroMarket directory.'
    }
    return $path
}

function Get-TrustedDacl([bool]$isDirectory) {
    $acl = [Security.AccessControl.RawAcl]::new(2, $trusted.Count)
    $flags = [Security.AccessControl.AceFlags]::None
    if ($isDirectory) { $flags = [Security.AccessControl.AceFlags]'ContainerInherit,ObjectInherit' }
    foreach ($sid in $trusted) {
        $ace = [Security.AccessControl.CommonAce]::new($flags,
            [Security.AccessControl.AceQualifier]::AccessAllowed,
            [int][Security.AccessControl.FileSystemRights]::FullControl,
            [Security.Principal.SecurityIdentifier]::new($sid), $false, $null)
        $acl.InsertAce($acl.Count, $ace)
    }
    return ,$acl
}

function Get-SafeDescriptor($entry) {
    $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($entry.Sddl)
    if ($descriptor.Owner.Value -notin $trusted) { $descriptor.Owner = $pc }
    $descriptor.DiscretionaryAcl = Get-TrustedDacl $entry.Directory
    $descriptor.SetFlags([Security.AccessControl.ControlFlags]([int]$descriptor.ControlFlags -bor 4100))
    return $descriptor.GetSddlForm([Security.AccessControl.AccessControlSections]'Owner,Access')
}

function Compare-Permissions([string]$actual, [string]$expected) {
    $left = [Security.AccessControl.RawSecurityDescriptor]::new($actual)
    $right = [Security.AccessControl.RawSecurityDescriptor]::new($expected)
    if (!$left.Owner.Equals($right.Owner) -or (([int]$left.ControlFlags -band 4100) -ne ([int]$right.ControlFlags -band 4100))) {
        return $false
    }
    if ($null -eq $left.DiscretionaryAcl -or $null -eq $right.DiscretionaryAcl) {
        return ($null -eq $left.DiscretionaryAcl -and $null -eq $right.DiscretionaryAcl)
    }
    $leftBytes = [byte[]]::new($left.DiscretionaryAcl.BinaryLength)
    $rightBytes = [byte[]]::new($right.DiscretionaryAcl.BinaryLength)
    $left.DiscretionaryAcl.GetBinaryForm($leftBytes, 0)
    $right.DiscretionaryAcl.GetBinaryForm($rightBytes, 0)
    return [Convert]::ToBase64String($leftBytes) -ceq [Convert]::ToBase64String($rightBytes)
}

function Test-PrivatePath([string]$path) {
    $item = Get-Item -LiteralPath $path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid ACL snapshot path.' }
    $acl = Get-Acl -LiteralPath $path
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) {
        throw 'ACL snapshot is not owned by a trusted account.'
    }
    $outside = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) |
        Where-Object { $_.AccessControlType -ne 'Allow' -or $_.IdentityReference.Value -notin $trusted }
    if ($outside) { throw 'ACL snapshot is not private.' }
}

function New-PrivateReportDirectory {
    $name = 'EuroMarket-Acl-Run-' + [guid]::NewGuid().ToString('N')
    $directory = Join-Path $env:LOCALAPPDATA $name
    if ($directory.StartsWith($projectRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The ACL snapshot directory must be outside the project.'
    }
    $security = [Security.AccessControl.DirectorySecurity]::new()
    $security.SetAccessRuleProtection($true, $false)
    foreach ($sid in $trusted) {
        $rule = [Security.AccessControl.FileSystemAccessRule]::new(
            [Security.Principal.SecurityIdentifier]::new($sid),
            [Security.AccessControl.FileSystemRights]::FullControl,
            [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',
            [Security.AccessControl.PropagationFlags]::None,
            [Security.AccessControl.AccessControlType]::Allow)
        $security.AddAccessRule($rule)
    }
    [IO.Directory]::CreateDirectory($directory, $security) | Out-Null
    Test-PrivatePath $directory
    return $directory
}

function Write-AclJson([string]$path, $data) {
    $stream = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew,
        [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($data | ConvertTo-Json -Depth 8))
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
    } finally {
        $stream.Dispose()
    }
}

$report = [ordered]@{
    Mode = $Mode
    Root = $projectRoot
    Operator = $operator.Name
    Planned = @()
    Unchanged = 0
    Changed = @()
    Errors = @()
    Snapshot = $null
    ReportPath = $null
}
$changes = [Collections.Generic.List[object]]::new()
$runDirectory = $null
$stage = 'preflight'
$current = '.'

try {
    # D:\Projects and the volume root are checked only. Their ACLs are never targets.
    foreach ($ancestor in @('D:\', 'D:\Projects')) {
        $item = Get-Item -LiteralPath $ancestor -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe project ancestor.' }
        if ($Mode -eq 'Restore') { continue }
        $mask = 64
        if ($ancestor -eq 'D:\Projects') { $mask = $mask -bor 851968 }
        $outside = (Get-Acl -LiteralPath $ancestor).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) |
            Where-Object { $_.IdentityReference.Value -notin $trusted -and $_.AccessControlType -eq 'Allow' -and
                !([int]$_.PropagationFlags -band 2) -and ([int]$_.FileSystemRights -band $mask) }
        if ($outside) { throw "An ancestor has untrusted delete or ACL rights: $ancestor" }
    }
    if (!([EuroMarketAclNative]::Inspect($projectRoot)).Directory) { throw 'EuroMarket root must be a directory.' }
    foreach ($required in @('config\app.js', 'scripts\start-with-backups.ps1', 'package.json')) {
        if (!(Test-Path -LiteralPath (Get-ProjectPath $required) -PathType Leaf)) { throw "Required file missing: $required" }
    }

    if ($Mode -eq 'Restore') {
        $sourcePath = [IO.Path]::GetFullPath($SnapshotPath)
        $sourceDirectory = Split-Path -Parent $sourcePath
        if ((Split-Path -Parent $sourceDirectory) -ine $env:LOCALAPPDATA -or
            (Split-Path -Leaf $sourceDirectory) -notmatch '^EuroMarket-Acl-Run-[a-f0-9]{32}$' -or
            (Split-Path -Leaf $sourcePath) -ine 'snapshot.json') {
            throw 'Use snapshot.json generated by this script in the local profile.'
        }
        Test-PrivatePath $sourceDirectory
        Test-PrivatePath $sourcePath
        $snapshot = Get-Content -LiteralPath $sourcePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($snapshot.Version -ne 1 -or $snapshot.Root -ine $projectRoot -or $snapshot.OwnerSid -ne $pc.Value) {
            throw 'Snapshot belongs to a different project or format.'
        }
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        # Restore the leaf objects before their parent directories.
        foreach ($saved in @($snapshot.Entries | Sort-Object { if ($_.Path -eq '.') { 0 } else { ($_.Path -split '\\').Count } } -Descending)) {
            $current = $saved.Path
            if (!$seen.Add($current)) { throw 'Duplicate snapshot entry.' }
            $entry = [EuroMarketAclNative]::Inspect((Get-ProjectPath $current))
            if ($entry.Id -ne $saved.Id -or $entry.Directory -ne $saved.Directory) {
                throw 'Snapshot object moved, was replaced, or has changed type.'
            }
            if (Compare-Permissions $entry.Sddl $saved.Sddl) { $report.Unchanged++; continue }
            $changes.Add([pscustomobject]@{Path=$current; Id=$entry.Id; Directory=$entry.Directory;
                Before=$entry.Sddl; Desired=$saved.Sddl})
        }
    } else {
        $queue = [Collections.Generic.Queue[string]]::new()
        $queue.Enqueue('.')
        while ($queue.Count) {
            $current = $queue.Dequeue()
            $path = Get-ProjectPath $current
            try {
                $entry = [EuroMarketAclNative]::Inspect($path)
                $desired = Get-SafeDescriptor $entry
                if (Compare-Permissions $entry.Sddl $desired) { $report.Unchanged++ }
                else {
                    $changes.Add([pscustomobject]@{Path=$current; Id=$entry.Id; Directory=$entry.Directory;
                        Before=$entry.Sddl; Desired=$desired})
                }
                if (!$entry.Directory) { continue }
                foreach ($child in Get-ChildItem -LiteralPath $path -Force) {
                    if ($current -eq '.') {
                        if (($child.PSIsContainer -and $child.Name -notin $runtimeDirs) -or
                            (!$child.PSIsContainer -and $child.Name -notmatch $rootFilePattern)) { continue }
                        $queue.Enqueue($child.Name)
                    } else {
                        $queue.Enqueue($current + '\' + $child.Name)
                    }
                }
            } catch {
                $report.Errors += [pscustomobject]@{Stage=$stage; Path=$current; Message=$_.Exception.Message}
            }
        }
    }
    $report.Planned = @($changes | ForEach-Object {
        $previous = [Security.AccessControl.RawSecurityDescriptor]::new($_.Before)
        $next = [Security.AccessControl.RawSecurityDescriptor]::new($_.Desired)
        [pscustomobject]@{Path=$_.Path; PreviousOwner=$previous.Owner.Value; PlannedOwner=$next.Owner.Value;
            PlannedAcl=$_.Desired}
    })
    if ($Mode -ne 'Preview' -and !$report.Errors.Count -and $changes.Count) {
        $stage = 'snapshot'
        $current = '.'
        [EuroMarketAclNative]::EnableRestorePrivilege()
        $runDirectory = New-PrivateReportDirectory
        $report.Snapshot = Join-Path $runDirectory 'snapshot.json'
        $report.ReportPath = Join-Path $runDirectory 'report.json'
        $entries = @($changes | ForEach-Object {
            [pscustomobject]@{Path=$_.Path; Id=$_.Id; Directory=$_.Directory; Sddl=$_.Before}
        })
        Write-AclJson $report.Snapshot ([ordered]@{Version=1; Root=$projectRoot; OwnerSid=$pc.Value;
            SavedUtc=[DateTime]::UtcNow.ToString('o'); Entries=$entries})
        Test-PrivatePath $report.Snapshot
        $savedCopy = Get-Content -LiteralPath $report.Snapshot -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($savedCopy.Entries.Count -ne $entries.Count) { throw 'ACL snapshot did not verify.' }
        for ($i = 0; $i -lt $entries.Count; $i++) {
            if ($savedCopy.Entries[$i].Id -cne $entries[$i].Id -or
                $savedCopy.Entries[$i].Path -cne $entries[$i].Path -or
                $savedCopy.Entries[$i].Sddl -cne $entries[$i].Sddl) { throw 'ACL snapshot did not verify.' }
        }
        $stage = 'apply-or-restore'
        foreach ($change in $changes) {
            $current = $change.Path
            $result = [EuroMarketAclNative]::Set((Get-ProjectPath $current), $change.Id, $change.Before, $change.Desired)
            $report.Changed += [pscustomobject]@{Path=$current; FinalAcl=$result.Sddl}
            if (!(Compare-Permissions $result.Sddl $change.Desired)) {
                throw 'Windows returned an ACL different from the requested ACL.'
            }
        }
    }
} catch {
    $report.Errors += [pscustomobject]@{Stage=$stage; Path=$current; Message=$_.Exception.Message}
}
if ($report.ReportPath) {
    try { Write-AclJson $report.ReportPath $report }
    catch {
        $report.Errors += [pscustomobject]@{Stage='report'; Path='.'; Message=$_.Exception.Message}
    }
}
$report | ConvertTo-Json -Depth 8
if ($report.Errors.Count) { exit 1 }
