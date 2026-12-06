param([Parameter(Mandatory=$true)][string]$ApplicationFolder)
$ErrorActionPreference='Stop'
$folder=(Resolve-Path -LiteralPath $ApplicationFolder).Path
if(-not(Test-Path -LiteralPath (Join-Path $folder 'HardwareDesignAgent.exe'))){throw '请选择已经构建的应用目录。'}
$manifest=Get-Content -LiteralPath (Join-Path $folder 'build-info.json') -Raw | ConvertFrom-Json
if($manifest.schemaVersion -ne 2 -or -not $manifest.files.Count){throw '构建清单缺失或版本较旧，请重新构建。'}
$actualFiles=@(Get-ChildItem -LiteralPath $folder -Recurse -File -Force | Where-Object FullName -NE (Join-Path $folder 'build-info.json') | ForEach-Object {$_.FullName.Substring($folder.Length+1).Replace('\','/')} | Sort-Object)
$expectedFiles=@($manifest.files.path | Sort-Object)
if(@(Compare-Object $expectedFiles $actualFiles).Count){throw '分发文件清单已变化，请重新构建。'}
foreach($entry in $manifest.files){
 $payloadPath=[IO.Path]::GetFullPath((Join-Path $folder $entry.path))
 if(-not $payloadPath.StartsWith($folder.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw '构建清单包含无效路径。'}
 if(-not(Test-Path -LiteralPath $payloadPath)-or(Get-FileHash -LiteralPath $payloadPath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256){throw ('分发文件已变化，请重新构建：'+$entry.path)}
}
$zip=$folder+'.zip'; $setup=$folder+'-setup.exe'
if((Test-Path -LiteralPath $zip)-or(Test-Path -LiteralPath $setup)){throw '分发文件已存在，请使用新的构建目录。'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($folder,$zip,[IO.Compression.CompressionLevel]::Optimal,$false)
$framework='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
& (Join-Path $framework 'csc.exe') /nologo /target:winexe /platform:x64 /utf8output ('/out:'+$setup) ('/resource:'+$zip+',payload.zip') /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll (Join-Path $PSScriptRoot 'Installer.cs')
if($LASTEXITCODE -ne 0){throw '安装程序编译失败，保留 ZIP 供检查。'}
Get-Item -LiteralPath $zip,$setup | Select-Object FullName,Length
