param([ValidateSet('windows','darwin')][string]$Platform='windows')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$base = "$PSScriptRoot\vendor"
$go = "$base\go\bin\go.exe"
$env:GOOS=$Platform
$env:CGO_ENABLED='0'
$env:GOTOOLCHAIN='local'
$env:GOPATH="$base\gopath"
$env:GOCACHE="$base\gocache"
$env:GOPROXY='off'
Set-Location "$base\zlib-src"
$commit = git rev-parse HEAD
if($commit -ne '1484717de019f2f4b8bff6cb862f88d0acdc8c56'){throw 'Unexpected zlib commit'}
$src = (Resolve-Path internal/cli/login.go).Path
$original = Get-Content -LiteralPath $src -Raw
$marker = 'password, _ := cmd.Flags().GetString("password")'
$patched = $original.Replace($marker,$marker + @'

        // MeowPost only. Avoid exposing the password in the process argument list.
        if os.Getenv("MEOWPOST_STDIN_LOGIN") == "1" {
            secret, readErr := io.ReadAll(io.LimitReader(os.Stdin, 65537))
            if readErr != nil || len(secret) == 0 || len(secret) > 65536 {
                return errors.New("invalid password input")
            }
            password = string(secret)
        }
'@)
if($patched -eq $original){throw 'Missing login handler'}
$out = if ($Platform -eq 'darwin') { "$base\mac" } else { $base }
$targets = if ($Platform -eq 'darwin') { 'x64','arm64' } else { 'x86','x64','arm64' }
New-Item -ItemType Directory -Force -Path $out | Out-Null
$patched | Set-Content "$out\login-$Platform.go" -Encoding utf8NoBOM
@{Replace=@{$src="$out\login-$Platform.go"}} | ConvertTo-Json | Set-Content "$out\overlay.json" -Encoding utf8NoBOM
foreach($target in $targets){
  $env:GOARCH=@{x86='386';x64='amd64';arm64='arm64'}[$target]
  $binary = if ($Platform -eq 'darwin') { "$out\zlib-$target" } else { "$base\$target\zlib-portable.exe" }
  & $go build -mod=readonly -overlay "$out\overlay.json" -trimpath -ldflags "-s -w -X github.com/heartleo/zlib/internal/zlib.Version=v0.0.16 -X github.com/heartleo/zlib/internal/zlib.Commit=$commit" -o $binary ./cmd/zlib
  if($LASTEXITCODE){throw "Build failed $target"}
  Write-Host "$target ready"
}
