param([switch]$SkipCLI)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
if(!$SkipCLI){
    & "$PSScriptRoot\build-cli.ps1" -Platform darwin
    Set-Location -LiteralPath $PSScriptRoot
}
$base="$PSScriptRoot\vendor"
$env:GOTOOLCHAIN='local'
$env:GOPATH="$base\gopath"
$env:GOCACHE="$base\gocache"
$env:GOPROXY='off'
$env:GOOS='darwin'
$env:CGO_ENABLED='0'
foreach($target in 'arm64','x64'){
    $env:GOARCH=@{x64='amd64';arm64='arm64'}[$target]
    & "$base\go\bin\go.exe" build -trimpath -ldflags '-s -w' -o "$base\mac\MeowPost-$target" "$PSScriptRoot\mac\launcher.go"
    if($LASTEXITCODE){throw "Launcher build failed: $target"}
}
& python -X utf8 "$PSScriptRoot\mac\package.py"
if($LASTEXITCODE){throw "macOS packaging failed"}

