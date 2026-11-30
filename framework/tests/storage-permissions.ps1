param([Parameter(Mandatory=$true)][string]$TestRoot, [Parameter(Mandatory=$true)][ValidateSet('deny','restore')][string]$Action)
$ErrorActionPreference = 'Stop'
$resolved = [IO.Path]::GetFullPath($TestRoot).TrimEnd([IO.Path]::DirectorySeparatorChar)
$temporaryParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
if ([IO.Path]::GetDirectoryName($resolved) -ne $temporaryParent -or [IO.Path]::GetFileName($resolved) -notmatch '^xhy-f3b-[A-Za-z0-9]+$') { throw 'Only a fresh test fixture directly under TEMP is allowed' }
$markerPath = Join-Path $resolved 'storage-test.json'
$marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
$target = [IO.Path]::GetFullPath((Join-Path $resolved 'shared'))
if ($marker.kind -ne 'xhy-synthetic-storage-test' -or $marker.root -ne $resolved -or $marker.target -ne $target) { throw 'Fixture ownership marker mismatch' }
foreach ($itemPath in @($resolved,$target)) { if ((Get-Item -LiteralPath $itemPath).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Fixture cannot be a reparse point' } }
$backup = Join-Path $resolved 'original-storage-acl.json'
$access = [Security.AccessControl.AccessControlSections]::Access
function Read-FixtureAccess([string]$Path) {
  if ([IO.Directory]::Exists($Path)) { return [IO.Directory]::GetAccessControl($Path, $access) }
  return [IO.File]::GetAccessControl($Path, $access)
}
function Write-FixtureAccess([string]$Path, [Security.AccessControl.FileSystemSecurity]$Acl) {
  if ($Acl -is [Security.AccessControl.DirectorySecurity]) { [IO.Directory]::SetAccessControl($Path, $Acl) }
  else { [IO.File]::SetAccessControl($Path, $Acl) }
}
if ($Action -eq 'deny') {
  if (Test-Path -LiteralPath $backup) { throw 'ACL evidence already exists' }
  # Child task roots may deliberately protect their ACLs. Save and change each exact existing object.
  $items = @((Get-Item -LiteralPath $target)) + @(Get-ChildItem -LiteralPath $target -Recurse -Force)
  $records = foreach ($item in $items) {
    $full = [IO.Path]::GetFullPath($item.FullName)
    if ($full -ne $target -and -not $full.StartsWith($target + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Target escaped fixture' }
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Fixture descendant cannot be a reparse point' }
    $acl = Read-FixtureAccess $full
    [pscustomobject]@{path=$full; sddl=$acl.GetSecurityDescriptorSddlForm($access)}
  }
  [IO.File]::WriteAllText($backup, (ConvertTo-Json -InputObject @($records) -Depth 3), [Text.UTF8Encoding]::new($false))
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  # Existing open diagnostic handles may continue writing; every new durable journal/file write must be denied.
  foreach ($record in $records) {
    $acl = Read-FixtureAccess $record.path
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, [Security.AccessControl.FileSystemRights]::Write, [Security.AccessControl.AccessControlType]::Deny)
    $acl.AddAccessRule($rule)
    Write-FixtureAccess $record.path $acl
  }
  Write-Output ('denied ' + @($records).Count + ' fixture objects')
} else {
  if (-not (Test-Path -LiteralPath $backup)) { Write-Output 'nothing to restore'; exit 0 }
  $records = Get-Content -LiteralPath $backup -Raw | ConvertFrom-Json
  foreach ($record in $records) {
    $full = [IO.Path]::GetFullPath($record.path)
    if ($full -ne $target -and -not $full.StartsWith($target + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'ACL evidence escaped fixture' }
    if (-not (Test-Path -LiteralPath $full)) { continue }
    if ((Get-Item -LiteralPath $full).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Restore target became a link' }
    $acl = Read-FixtureAccess $full
    $acl.SetSecurityDescriptorSddlForm($record.sddl, $access)
    Write-FixtureAccess $full $acl
  }
  Write-Output 'restored exact fixture ACLs'
}
