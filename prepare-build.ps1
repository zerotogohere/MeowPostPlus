# Prepare the pinned toolchain and dependencies for both portable builds.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$vendor = Join-Path $PSScriptRoot 'vendor'
$nodeVersion = '22.24.0'
$zlibCommit = '1484717de019f2f4b8bff6cb862f88d0acdc8c56'
foreach ($folder in 'x86','x64','arm64','mac') {
    New-Item -ItemType Directory -Path (Join-Path $vendor $folder) -Force | Out-Null
}

function Get-CheckedArchive($Source, $Destination, $Sha256) {
    if (!(Test-Path -LiteralPath $Destination)) {
        $partial = "$Destination.partial"
        Invoke-WebRequest -Uri $Source -OutFile $partial -TimeoutSec 600
        if ((Get-FileHash -LiteralPath $partial).Hash -ne $Sha256) {
            throw "Unexpected SHA-256 for $Source"
        }
        Move-Item -LiteralPath $partial -Destination $Destination
    }
    if ((Get-FileHash -LiteralPath $Destination).Hash -ne $Sha256) {
        throw "Unexpected SHA-256 for $Destination"
    }
}
$goZip = Join-Path $vendor 'go.zip'
Get-CheckedArchive 'https://go.dev/dl/go1.26.12.windows-amd64.zip' $goZip '9c7ccefaccc9865cc5493fb02f6eddc053d45acbc6e86f30ab6c400613d7fcf4'
$go = Join-Path $vendor 'go/bin/go.exe'
if (!(Test-Path -LiteralPath $go)) {
    Expand-Archive -LiteralPath $goZip -DestinationPath $vendor
}

$nodeRoot = "https://nodejs.org/dist/v$nodeVersion"
$windows = @{
    x64   = '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'
    arm64 = '05f458a6f16a9f035b1ee8e007416892b081fc3e3ce89f8f60feba99a8efae61'
    x86   = '84d57b85e8e4feb8331359194863713979278f5d27e1c50a2cd9a83aacfb532d'
}
foreach ($arch in $windows.Keys) {
    Get-CheckedArchive "$nodeRoot/node-v$nodeVersion-win-$arch.zip" "$vendor/node-$arch.zip" $windows[$arch]
}
$mac = @{
    x64   = 'c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741'
    arm64 = '3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b'
}
foreach ($arch in $mac.Keys) {
    $name = "node-v$nodeVersion-darwin-$arch.tar.gz"
    Get-CheckedArchive "$nodeRoot/$name" "$vendor/mac/$name" $mac[$arch]
}
@(
    'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825  win-x64/node.exe'
    '9f698fb1ce34f5441dda74f36bc1cc3a8ccc0b602117db17fc6c96544d6ed0ac  win-arm64/node.exe'
    '028b5b7034737b404997f65a9f594100d8cd39e0f138e0aaa56f2c991d16909d  win-x86/node.exe'
) | Set-Content -LiteralPath "$vendor/SHASUMS256.txt" -Encoding ascii

$signer = 'apple-codesign-0.29.0-x86_64-pc-windows-msvc.zip'
Get-CheckedArchive "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F0.29.0/$signer" "$vendor/mac/$signer" '54bb500e2da7a8de02fcae0f331d1cac6e6d7173b4281042ff9c528ba3159aaa'
if (!(Test-Path -LiteralPath "$vendor/mac/rcodesign.exe")) {
    Expand-Archive -LiteralPath "$vendor/mac/$signer" -DestinationPath "$vendor/mac/signer" -Force
    $signerFile = Get-ChildItem -LiteralPath "$vendor/mac/signer" -Recurse -File -Filter rcodesign.exe | Select-Object -First 1
    if (!$signerFile) { throw 'rcodesign.exe is missing from the archive' }
    Copy-Item -LiteralPath $signerFile.FullName -Destination "$vendor/mac/rcodesign.exe"
}

$zlib = Join-Path $vendor 'zlib-src'
if (!(Test-Path -LiteralPath "$zlib/.git")) {
    git clone https://github.com/heartleo/zlib.git $zlib
    if ($LASTEXITCODE) { throw 'Failed to clone zlib' }
    git -C $zlib checkout --detach $zlibCommit
    if ($LASTEXITCODE) { throw 'Failed to select the zlib commit' }
}
if ((git -C $zlib rev-parse HEAD) -ne $zlibCommit) {
    throw "The zlib checkout must be at $zlibCommit"
}
$env:GOTOOLCHAIN = 'local'
$env:GOPATH = "$vendor/gopath"
$env:GOCACHE = "$vendor/gocache"
Push-Location -LiteralPath $zlib
try {
    & $go mod download
    if ($LASTEXITCODE) { throw 'Failed to download the zlib dependencies' }
} finally {
    Pop-Location
}
foreach ($project in 'app','vendor/parser') {
    npm.cmd ci --prefix $project --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE) { throw "Failed to install dependencies for $project" }
}
