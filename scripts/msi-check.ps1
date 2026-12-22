# Installs the built MSI silently, checks where Windows put it, and removes it again.
#   pwsh scripts/msi-check.ps1 -Msi <file>             for this account only: needs no administrator
#   pwsh scripts/msi-check.ps1 -Msi <file> -Everyone   for every account: needs an elevated prompt
#   … -Language 1031                                   with the installer in German
# It stops before doing anything when a copy of that kind is already installed. CI runs both.
param(
  [Parameter(Mandatory)][string]$Msi,
  [switch]$Everyone,
  # A language's number, as 1031 (German): the installer in that language, not in the account's own.
  [int]$Language
)
$ErrorActionPreference = 'Stop'

$conf = Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot '../app/src-tauri/tauri.conf.json') | ConvertFrom-Json
$name = $conf.productName
$key = "Software\$($conf.bundle.publisher)\$name"
$Msi = (Resolve-Path -LiteralPath $Msi).ProviderPath
$log = Join-Path ([IO.Path]::GetTempPath()) "rozkriy-msi-check-$PID.log"

if ($Everyone) {
  $kind = 1; $props = @()
  $root = Join-Path $env:ProgramFiles 'WoodWay'
  $hive = 'HKLM:'; $otherHive = 'HKCU:'
  $desktop = [Environment]::GetFolderPath('CommonDesktopDirectory')
  $menu = [Environment]::GetFolderPath('CommonPrograms')
} else {
  $kind = 0; $props = @('ALLUSERS=2', 'MSIINSTALLPERUSER=1')
  $root = Join-Path $env:LOCALAPPDATA 'Programs\WoodWay'
  $hive = 'HKCU:'; $otherHive = 'HKLM:'
  $desktop = [Environment]::GetFolderPath('DesktopDirectory')
  $menu = [Environment]::GetFolderPath('Programs')
}
$dir = Join-Path $root 'Rozkriy'
if ($Language) { $props += "TRANSFORMS=:$Language" }

$installer = New-Object -ComObject WindowsInstaller.Installer
# The installed copies of either kind, and those of this one (AssignmentType: 0 for one account, 1 for every).
function Get-AllCopies { @($installer.RelatedProducts("{$($conf.bundle.windows.wix.upgradeCode)}") | Where-Object { $_ }) }
function Get-Copies { @(Get-AllCopies | Where-Object { [int]$installer.ProductInfo($_, 'AssignmentType') -eq $kind }) }
function Invoke-Msi([string[]]$Arguments) {
  $p = Start-Process msiexec.exe -ArgumentList ($Arguments + @('/qn', '/norestart', '/l*v', "`"$log`"")) -Wait -PassThru
  # 3010: done, a restart is wanted.
  if ($p.ExitCode -notin 0, 3010) { throw "msiexec $($Arguments -join ' ') ended with $($p.ExitCode); its log: $log" }
}
function Assert([bool]$Ok, [string]$What) {
  if (-not $Ok) { throw "FAILED: $What (log: $log)" }
  "ok: $What"
}

if (@(Get-Copies).Count) { throw "«$name» is already installed for this kind of install: remove it first." }
if (Test-Path -LiteralPath $dir) { throw "$dir already exists: look at it first." }
$before = (Get-ItemProperty -Path "$otherHive\$key" -ErrorAction SilentlyContinue).InstallDir
$others = @(Get-AllCopies)
# The folder is the person's choice and may hold shortcuts of their own: those stay. One left by a copy
# in another language goes (Korean here: none of the languages this is run in).
$rootWasThere = Test-Path -LiteralPath $root
New-Item -ItemType Directory $dir -Force | Out-Null
$theirs = Join-Path $dir 'Моя робота.lnk'
$old = Join-Path $dir 'Rozkriy 제거.lnk'
Set-Content -LiteralPath $theirs, $old -Value 'msi-check'

try {
  Invoke-Msi (@('/i', "`"$Msi`"") + $props)
  Assert (@(Get-Copies).Count -eq 1 -and @(Get-AllCopies).Count -eq $others.Count + 1) "one copy, of the kind asked for ($(if ($Everyone) { 'every account' } else { 'this account' }))"
  Assert (Test-Path -LiteralPath (Join-Path $dir 'rozkriy.exe')) "the program is in $dir"
  Assert ((Get-ItemProperty "$hive\$key").InstallDir.TrimEnd('\') -eq $dir) "$hive holds its folder"
  Assert ((Get-ItemProperty -Path "$otherHive\$key" -ErrorAction SilentlyContinue).InstallDir -eq $before) "$otherHive is untouched"
  # Its name goes by the installer's language: «Розкрій» in Ukrainian, «Rozkriy» in any other.
  $shown = $installer.ProductInfo(@(Get-Copies)[0], 'InstalledProductName')
  $fits = switch ($Language) { 0 { $name, 'Rozkriy' } 1058 { $name } default { 'Rozkriy' } }
  Assert ($shown -cin $fits) "it is called «$shown»"
  Assert (Test-Path -LiteralPath (Join-Path $desktop "$shown.lnk")) "a shortcut in $desktop"
  Assert (Test-Path -LiteralPath (Join-Path $menu "$shown\$shown.lnk")) "a shortcut in $menu"
  Assert (Test-Path -LiteralPath $theirs) 'a shortcut of the person in the folder stays'
  Assert (-not (Test-Path -LiteralPath $old)) 'an uninstall shortcut in another language is gone'
} finally {
  # Whatever this run installed, of the wrong kind too.
  foreach ($c in Get-AllCopies | Where-Object { $_ -notin $others }) { Invoke-Msi @('/x', $c) }
  $left = @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue | ForEach-Object Name)
  # What this script put there, and the folders it made if nothing else is in them.
  Remove-Item -LiteralPath $theirs, $old -ErrorAction SilentlyContinue
  foreach ($d in @($dir) + @(if (-not $rootWasThere) { $root })) {
    if ((Test-Path -LiteralPath $d) -and -not (Get-ChildItem -LiteralPath $d -Force)) { Remove-Item -LiteralPath $d }
  }
}
Assert (@(Get-Copies).Count -eq 0) 'removed'
Assert ($left.Count -eq 1 -and $left[0] -eq (Split-Path -Leaf $theirs)) "nothing of it is left in its folder ($($left -join ', '))"
Assert (-not (Test-Path -LiteralPath $dir)) 'its folder is gone'
Assert (-not (Test-Path -LiteralPath (Join-Path $desktop "$shown.lnk"))) 'its desktop shortcut is gone'
Assert (-not (Test-Path -Path "$hive\$key")) 'its registry key is gone'
Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
