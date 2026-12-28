param([string]$OutputDirectory = "$PSScriptRoot\dist")
$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$vendor="$PSScriptRoot\vendor"
$out=$OutputDirectory
New-Item $out -ItemType Directory -Force | Out-Null
Add-Type -AssemblyName System.Drawing
$iconFile="$vendor\meow.ico"
$png=[Drawing.Image]::FromFile("$PSScriptRoot\app\public\app-icon.png")
$bw=[IO.BinaryWriter]::new([IO.File]::Create($iconFile))
$sizes=@(16,24,32,48,64,128,256)
$bw.Write([uint16]0);$bw.Write([uint16]1);$bw.Write([uint16]$sizes.Count)
$data=[IO.MemoryStream]::new()
foreach($n in $sizes){
    $bitmap=[Drawing.Bitmap]::new($png,$n,$n)
    $offset=$data.Position
    $bitmap.Save($data,[Drawing.Imaging.ImageFormat]::Png); $bitmap.Dispose()
    $bw.Write([uint16](($n%256)*257));$bw.Write([uint16]0);$bw.Write([uint16]1);$bw.Write([uint16]32)
    $bw.Write([uint32]($data.Position-$offset)); $bw.Write([uint32](6+16*$sizes.Count+$offset))
}
$bw.Write($data.ToArray()); $bw.Dispose(); $data.Dispose(); $png.Dispose()
$resources=@()
$hashes=@{x64='4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366';arm64='05f458a6f16a9f035b1ee8e007416892b081fc3e3ce89f8f60feba99a8efae61';x86='84d57b85e8e4feb8331359194863713979278f5d27e1c50a2cd9a83aacfb532d'}
foreach($arch in 'x64','x86','arm64'){
    $source="$vendor\node-$arch.zip"
    if((Get-FileHash $source).Hash -ne $hashes[$arch]){throw "Invalid Node.js $arch"}
    $node=[IO.Compression.ZipFile]::OpenRead($source)
    $prefix="node-v22.24.0-win-$arch"
    foreach($part in 'node.exe','LICENSE'){
        $file="$vendor\$arch\node-$part"
        if(!(Test-Path $file)){[IO.Compression.ZipFileExtensions]::ExtractToFile($node.GetEntry("$prefix/$part"),$file)}
    }
    $node.Dispose()
    $exe="$vendor\$arch\node-node.exe"
    if((Get-FileHash $exe).Hash -ne ((Get-Content "$vendor\SHASUMS256.txt" | Where-Object { $_.EndsWith("win-$arch/node.exe") }) -split ' ')[0]) {throw 'Node.exe digest mismatch'}
    $files=[ordered]@{'node.exe'=$exe; 'zlib.exe'="$vendor\$arch\zlib-portable.exe"; 'licenses/Node.txt'="$vendor\$arch\node-LICENSE";'licenses/zlib.txt'="$vendor\zlib-src\LICENSE";'licenses/MeowPost.txt'="$PSScriptRoot\app\LICENSE";'licenses/Go.txt'="$vendor\go\LICENSE";'licenses/说明.txt'="$PSScriptRoot\说明.txt"}
    foreach($module in 'parse5','entities'){
        $files["licenses/$module.txt"]="$vendor\parser\node_modules\$module\LICENSE"
    }
    $pwRoot=Join-Path $PSScriptRoot 'app\node_modules\playwright-core'
    if((Get-Content "$pwRoot\package.json" -Raw | ConvertFrom-Json).version -ne '1.66.0'){throw 'Run npm ci --prefix app'}
    foreach($item in Get-ChildItem -LiteralPath $pwRoot -File -Recurse){
        $relative=[IO.Path]::GetRelativePath($pwRoot,$item.FullName).Replace('\','/')
        $files["node_modules/playwright-core/$relative"]=$item.FullName
    }
    foreach($name in 'browser.mjs','weread-web.mjs','server.mjs','libgen.mjs','yandex.mjs','parse5.mjs','public/app.js','public/index.html','public/app-icon.png','public/style.css'){
        $files[$name]="$PSScriptRoot\app\$name"
    }
    $manifest=foreach($entry in $files.GetEnumerator()){(Get-FileHash $entry.Value).Hash+' '+$entry.Key}
    $txt="$vendor\$arch.txt"
    $zipPath="$vendor\$arch.zip"
    $manifest | Set-Content $txt -Encoding utf8NoBOM
    $stream=[IO.File]::Create($zipPath)
    $archive=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach($entry in $files.GetEnumerator()){
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$entry.Value,$entry.Key,[IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally {$archive.Dispose();$stream.Dispose()}
    $resources+="/resource:$txt,$arch.txt"
    $resources+="/resource:$zipPath,$arch.zip"
}
& "$vendor\x64\node-node.exe" --check app/weread-web.mjs
if($LASTEXITCODE){throw 'web upload syntax'}
& "$vendor\x64\node-node.exe" --check app/server.mjs
if($LASTEXITCODE){throw 'server syntax'}
& "$vendor\x64\node-node.exe" --check app/public/app.js
if($LASTEXITCODE){throw 'page syntax'}
$bin="$out\MeowPostPlus-Windows.exe"
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /target:winexe /platform:anycpu /optimize+ /r:System.IO.Compression.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll "/win32icon:$iconFile" "/out:$bin" @resources Launcher.cs
if($LASTEXITCODE){throw 'Launcher compilation failed'}
Get-Item $bin | Select-Object FullName,Length
Get-FileHash $bin | Format-List Hash
