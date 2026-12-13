$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$dir=Join-Path $PSScriptRoot 'vendor\测试目录 有空格'
New-Item -ItemType Directory $dir -Force | Out-Null
$exe=Join-Path $dir '超级喵邮局 测试.exe'
Copy-Item 'dist\MeowPostPlus-Windows.exe' $exe -Force
$env:PATH="$env:WINDIR\System32;$env:WINDIR"
$homeDir=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MeowPost'
$statusFile="$homeDir\running.txt"
if(Test-Path $statusFile){throw 'MeowPost already running'}
$listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,4318)
try {
  $listener.Start()
  $p=Start-Process -FilePath $exe -ArgumentList '--no-browser' -WindowStyle Hidden -PassThru
  for($i=0;$i -lt 100 -and !$p.HasExited -and !(Test-Path $statusFile);$i++){Start-Sleep -Milliseconds 200}
  if(!(Test-Path $statusFile)){
     "exit=$($p.ExitCode)"
     Get-Content "$homeDir\startup-error.txt" -ErrorAction SilentlyContinue
     throw 'No startup record'
  }
  $url=(Get-Content $statusFile -Raw).Trim()
  if($url -notmatch '^http://127\.0\.0\.1:\d+$' -or $url.EndsWith(':4318')){throw 'port fallback failed'}
  "Ready $url"
  $bootstrap=Invoke-RestMethod "$url/api/bootstrap" -NoProxy -TimeoutSec 5
  foreach($path in '/','/app.js','/style.css','/api/jobs','/api/settings','/api/status'){
    $r=Invoke-WebRequest "$url$path" -NoProxy -TimeoutSec 10
    "$path $($r.StatusCode) $($r.RawContentLength)"
    if($path -eq '/api/status'){($r.Content | ConvertFrom-Json).version}
  }
  if((Invoke-WebRequest "$url/api/exit" -NoProxy -Method Post -SkipHttpErrorCheck).StatusCode -ne 400){throw 'unexpected exit response'}
  $p2=Start-Process -FilePath $exe -ArgumentList '--no-browser' -WindowStyle Hidden -PassThru
  if(!$p2.WaitForExit(4500) -or $p2.ExitCode -ne 0 -or $p.HasExited){throw 'second instance failed'}
  'Single instance OK'
} finally {
  $listener.Stop()
  if($bootstrap.token){
    Invoke-RestMethod "$url/api/exit" -Method Post -Headers @{'X-Zlib-Token'=$bootstrap.token} -NoProxy -TimeoutSec 5 | Out-Null
    if(!$p.WaitForExit(6000) -or $p.ExitCode -ne 0 -or (Test-Path $statusFile)){throw 'Exit failed'}
    'Clean exit OK'
  }
}
