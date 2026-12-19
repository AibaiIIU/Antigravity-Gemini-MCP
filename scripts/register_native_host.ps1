param(
    [string]$ExtensionId
)

$ErrorActionPreference = "Stop"

$FallbackExtensionId = "dlhddmhohmbgpahhepiaeiffilhlhchd"
$HostName = "com.antigravity.gemini_bridge"
$EnvRoot = "D:\AntiGravity Project\Gemini_Bridge_Env"
$HostBatPath = Join-Path $EnvRoot "scripts\native_host.bat"
$ManifestDir = Join-Path $EnvRoot "native-messaging"
$ManifestPath = Join-Path $ManifestDir "$HostName.json"
$RegPath = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"

function Resolve-EdgeExtensionId {
    $securePref = Join-Path $env:LOCALAPPDATA "Microsoft\Edge\User Data\Default\Secure Preferences"
    if (-not (Test-Path -LiteralPath $securePref)) {
        return $null
    }

    try {
        $raw = Get-Content -LiteralPath $securePref -Raw -Encoding UTF8
        $json = $raw | ConvertFrom-Json
        $settings = $json.extensions.settings
        if ($settings) {
            foreach ($prop in $settings.PSObject.Properties) {
                $extPath = $prop.Value.path
                if ($extPath -and ($extPath -like "*gemini-bridge*")) {
                    return $prop.Name
                }
            }
        }
    } catch {
        # Ignore malformed preferences and use fallback ID below.
    }

    return $null
}

if (-not $ExtensionId) {
    $ExtensionId = Resolve-EdgeExtensionId
}
if (-not $ExtensionId) {
    $ExtensionId = $FallbackExtensionId
}
$ExtensionId = $ExtensionId.Trim()

if (-not (Test-Path -LiteralPath $HostBatPath)) {
    throw "Native host wrapper not found: $HostBatPath"
}

if (-not (Test-Path -LiteralPath $ManifestDir)) {
    New-Item -ItemType Directory -Path $ManifestDir -Force | Out-Null
}

$manifestObj = [ordered]@{
    name = $HostName
    description = "Gemini Bridge Native Messaging Host (Auto-start local read-only daemon)"
    path = $HostBatPath
    type = "stdio"
    allowed_origins = @(
        "chrome-extension://$ExtensionId/"
    )
}

$jsonText = $manifestObj | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($ManifestPath, "$jsonText`r`n", [System.Text.UTF8Encoding]::new($false))

if (-not (Test-Path -LiteralPath $RegPath)) {
    New-Item -Path $RegPath -Force | Out-Null
}
Set-Item -Path $RegPath -Value $ManifestPath

Write-Host "[gemini-bridge] Native Messaging Host registered." -ForegroundColor Green
Write-Host "  Extension ID : $ExtensionId"
Write-Host "  Manifest     : $ManifestPath"
Write-Host "  Registry Key : $RegPath"
