<#
.SYNOPSIS
  Puts the installer's other languages into the MSI that `tauri build` made.

.DESCRIPTION
  Tauri builds an MSI for one language (Ukrainian: bundle.windows.wix.language). Windows Installer can
  hold others in the same file: a transform for each, named by the language's number, which Windows
  applies by itself when the person's language is one of those the package lists. This links the build's
  own object file (target/release/wix) once more for every file in app/src-tauri/windows/locales, takes
  the difference to the Ukrainian MSI and stores it there. WiX brings its pages' translations; a
  language it lacks gets its pages in English.

  The MSI is changed in place, so sign it for the updater after this, never before.

.EXAMPLE
  ./scripts/msi-languages.ps1 -Msi app/src-tauri/target/release/bundle/msi/Розкрій_0.2.0_x64_uk-UA.msi
#>
param(
    [Parameter(Mandatory)] [string] $Msi,
    # The folder of the build's main.wixobj.
    [string] $Objects = (Join-Path $PSScriptRoot '../app/src-tauri/target/release/wix/x64'),
    [string] $Locales = (Join-Path $PSScriptRoot '../app/src-tauri/windows/locales'),
    [string] $WixTools = (Join-Path $env:LOCALAPPDATA 'tauri/WixTools-3.14.1')
)

$ErrorActionPreference = 'Stop'

# Other numbers Windows may name a language by (its regions), and languages the app has not, which get
# the English texts: any other one gets the package's own Ukrainian (Russian too, as in the app).
$regions = @{
    'ar-SA' = 2049, 3073, 4097, 5121, 6145, 7169, 8193, 9217, 10241, 11265, 12289, 13313, 14337, 15361, 16385
    'de-DE' = 2055, 3079, 4103, 5127
    'en-US' = 2057, 3081, 4105, 5129, 6153, 7177, 8201, 9225, 10249, 11273, 12297, 13321, 14345, 15369, 16393, 17417, 18441,
        1027, 1037, 1039, 1052, 1056, 1064, 1065, 1067, 1068, 1069, 1071, 1078, 1079, 1087, 1088, 1089, 1090, 1091, 1093, 1094,
        1095, 1097, 1098, 1099, 1100, 1102, 1104, 1106, 1107, 1108, 1109, 1110, 1118, 1121, 1124, 1134, 2108, 2117,
        1047, 1059, 1070, 1072, 1073, 1074, 1075, 1076, 1077, 1080, 1082, 1083, 1085, 1092, 1096, 1101, 1103, 1105,
        1111, 1113, 1114, 1115, 1119, 1122, 1123, 1125, 1126, 1129, 1130, 1132, 1133, 1135, 1136, 1138, 1139, 1140,
        1141, 1143, 1144, 1145, 1146, 1148, 1150, 1152, 1153, 1154, 1155, 1156, 1157, 1159, 1160, 1169, 2080, 2092,
        2094, 2098, 2107, 2115, 2118, 2121, 2128, 2137, 2141, 2144, 2145, 2151, 2163, 3131, 3152, 3153, 4155, 4191,
        5179, 6203, 7227, 8251, 9275
    'es-ES' = 1034, 2058, 4106, 5130, 6154, 7178, 8202, 9226, 10250, 11274, 12298, 13322, 14346, 15370, 16394, 17418, 18442, 19466, 20490, 21514
    'fr-FR' = 2060, 3084, 4108, 5132, 6156
    'hr-HR' = 4122, 5146, 8218
    'id-ID' = 1086, 2110
    'it-IT' = 2064
    'nb-NO' = 2068
    'nl-NL' = 2067
    'pt-BR' = 2070
    'ro-RO' = 2072
    'sr-Latn-RS' = 2074, 3098, 6170, 7194, 10266, 11290, 12314
    'sv-SE' = 2077
    'zh-CN' = 4100
    'zh-TW' = 3076, 5124
}

$Msi = (Resolve-Path -LiteralPath $Msi).Path
$Objects = (Resolve-Path -LiteralPath $Objects).Path
$work = Join-Path ([IO.Path]::GetTempPath()) "rozkriy-msi-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory $work | Out-Null

# WiX's own .NET face of Windows Installer.
Add-Type -Path (Join-Path $WixTools 'Microsoft.Deployment.WindowsInstaller.dll')

try {
    $files = Get-ChildItem -LiteralPath $Locales -Filter *.wxl | Where-Object BaseName -NE 'uk-UA' | Sort-Object BaseName
    # The first link packs the program; the others, side by side, each take a copy of that cabinet.
    $link = {
        param($file, $work, $objects, $wix)
        $xml = [xml](Get-Content -Raw -Encoding UTF8 -LiteralPath $file.FullName)
        # English pages stand in for a language WiX has none of.
        $cultures = @($xml.WixLocalization.Culture, 'en-us') | Select-Object -Unique
        $out = Join-Path $work "$($file.BaseName).msi"
        $cab = Join-Path $work "cab-$($file.BaseName)"
        if (Test-Path (Join-Path $work 'cab')) { Copy-Item -Recurse (Join-Path $work 'cab') $cab }
        $said = & (Join-Path $wix 'light.exe') -nologo -sval -spdb -ext WixUIExtension -ext WixUtilExtension "-cultures:$($cultures -join ';')" `
            -loc $file.FullName -cc $cab -reusecab -o $out (Join-Path $objects 'main.wixobj') 2>&1
        if ($LASTEXITCODE -ne 0) { throw "light.exe failed for $($file.BaseName): $($said | Out-String)" }
    }
    Push-Location $Objects
    & $link $files[0] $work $Objects $WixTools
    Rename-Item (Join-Path $work "cab-$($files[0].BaseName)") 'cab'
    Pop-Location
    $linkText = $link.ToString()
    $files | Select-Object -Skip 1 | ForEach-Object -ThrottleLimit 4 -Parallel {
        Set-Location $using:Objects
        & ([scriptblock]::Create($using:linkText)) $_ $using:work $using:Objects $using:WixTools
    }

    $edit = [Microsoft.Deployment.WindowsInstaller.DatabaseOpenMode]::Transact
    $read = [Microsoft.Deployment.WindowsInstaller.DatabaseOpenMode]::ReadOnly
    $value = "SELECT ``Value`` FROM ``Property`` WHERE ``Property`` = '{0}'"

    # The difference of an open package to another, the Ukrainian one as a rule, which is opened for
    # each: Windows Installer fails on the 31st comparison with one open file.
    function Write-Difference($Package, [string] $Transform, [string] $Other = $Msi) {
        $from = [Microsoft.Deployment.WindowsInstaller.Database]::new($Other, $read)
        try {
            if (-not $Package.GenerateTransform($from, $Transform)) { throw "no difference to $(Split-Path -Leaf $Other)" }
            $Package.CreateTransformSummaryInfo($from, $Transform, 'None', 'None')
        } finally { $from.Close() }
    }

    $base = [Microsoft.Deployment.WindowsInstaller.Database]::new($Msi, $read)
    try {
        $code = $base.ExecuteScalar($value, 'ProductCode')
        $languages = @([int]$base.ExecuteScalar($value, 'ProductLanguage'))
    } finally { $base.Close() }
    $made = [ordered]@{}
    foreach ($file in $files) {
        $db = [Microsoft.Deployment.WindowsInstaller.Database]::new((Join-Path $work "$($file.BaseName).msi"), $edit)
        $transform = Join-Path $work "$($file.BaseName).mst"
        try {
            # One product in every language, or an update could not tell it is the same.
            $db.Execute("UPDATE ``Property`` SET ``Value`` = '$code' WHERE ``Property`` = 'ProductCode'")
            $db.Commit()
            $language = [int]$db.ExecuteScalar($value, 'ProductLanguage')
            Write-Difference $db $transform
        } catch { throw "$($file.BaseName): $($_.Exception.GetBaseException().Message)" } finally { $db.Close() }
        if ($made.Contains("$language")) { throw "$($file.BaseName): language number $language is taken" }
        $made["$language"] = $transform
    }
    # Ukrainian by its number too, for a silent install by SYSTEM, whose own language is often
    # English: TRANSFORMS=:1058. Windows applies the transform of the computer's language first and
    # the one asked for over it, so this one is the difference to another language's installer: it
    # writes every text again in Ukrainian. Arabic, because its pages also run right to left.
    $own = Join-Path $work 'uk-UA.msi'
    Copy-Item -LiteralPath $Msi $own
    $db = [Microsoft.Deployment.WindowsInstaller.Database]::new($own, $edit)
    try {
        Write-Difference $db "$own.mst" (Join-Path $work 'ar-SA.msi')
    } finally { $db.Close() }
    $made["$($languages[0])"] = "$own.mst"
    # The regions after every language's own number, so that none of them takes one.
    foreach ($file in $files) {
        foreach ($number in $regions[$file.BaseName]) {
            if ($number -and -not $made.Contains("$number")) { $made["$number"] = Join-Path $work "$($file.BaseName).mst" }
        }
    }

    $base = [Microsoft.Deployment.WindowsInstaller.Database]::new($Msi, $edit)
    try {
        foreach ($number in $made.Keys) {
            $record = [Microsoft.Deployment.WindowsInstaller.Record]::new(2)
            $record.SetString(1, $number)
            $record.SetStream(2, $made[$number])
            $base.Execute('INSERT INTO `_Storages` (`Name`, `Data`) VALUES (?, ?)', $record)
            $record.Close()
            if ($languages -notcontains [int]$number) { $languages += [int]$number }
        }
        # «x64;1058,1033,…»: the languages Windows looks for the person's own in; the first is the package's.
        $base.SummaryInfo.Template = "x64;$($languages -join ',')"
        # Commit writes the summary too; writing it apart as well fails.
        $base.Commit()
    } finally { $base.Close() }
    "$(Split-Path -Leaf $Msi): $($files.Count) languages added to Ukrainian, $($languages.Count) language numbers, $([math]::Round((Get-Item -LiteralPath $Msi).Length / 1MB, 1)) MB"
    if (Test-Path -LiteralPath "$Msi.sig") { Write-Warning 'The signature beside it was made before: sign the MSI again.' }
} finally {
    Remove-Item -Recurse -Force -LiteralPath $work
}
