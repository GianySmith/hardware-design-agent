param([Parameter(Mandatory=$true)][string]$ApplicationFolder,
 [Parameter(Mandatory=$true)][string]$Target,
 [Parameter(Mandatory=$true)][string]$Report)
$ErrorActionPreference='Stop'
$folder=(Resolve-Path -LiteralPath $ApplicationFolder).Path
$installer=$folder+'-setup.exe'
$targetPath=[IO.Path]::GetFullPath($Target)
$reportPath=[IO.Path]::GetFullPath($Report)
if((Test-Path -LiteralPath $targetPath)-or(Test-Path -LiteralPath $reportPath)){throw '验证目标或报告已存在，请选择新路径。'}
if(-not(Test-Path -LiteralPath $installer)){throw '未找到构建目录对应的安装程序。'}
$manifest=Get-Content -LiteralPath (Join-Path $folder 'build-info.json') -Raw | ConvertFrom-Json
if($manifest.schemaVersion -ne 2){throw '请用当前构建脚本重新生成分发文件。'}
function Invoke-InstallerProbe {
 $probe=Start-Process -FilePath $installer -ArgumentList @('--extract',('"'+$targetPath+'"')) -WindowStyle Hidden -PassThru
 if(-not $probe.WaitForExit(30000)){throw '安装包验证超时，请检查该测试进程。'}
 $probe.Refresh()
 return $probe.ExitCode
}
$first=Invoke-InstallerProbe
if($first -ne 0){throw ('安装包解包失败：'+$first)}
foreach($entry in $manifest.files){
 $path=[IO.Path]::GetFullPath((Join-Path $targetPath $entry.path))
 if(-not $path.StartsWith($targetPath.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw '构建清单包含无效路径。'}
 if(-not(Test-Path -LiteralPath $path)-or(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256){throw ('安装后文件不一致：'+$entry.path)}
}
$nodeVersion=(& (Join-Path $targetPath 'runtime/node.exe') --version).Trim()
if($nodeVersion -ne $manifest.node){throw '安装后运行环境版本不一致。'}
$repeat=Invoke-InstallerProbe
if($repeat -eq 0){throw '安装程序没有拒绝覆盖已有目录。'}
foreach($entry in $manifest.files){
 if((Get-FileHash -LiteralPath (Join-Path $targetPath $entry.path) -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256){throw ('拒绝覆盖后文件变化：'+$entry.path)}
}
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($reportPath)) | Out-Null
@{status='pass';checkedAt=(Get-Date).ToUniversalTime().ToString('o');applicationFolder=$folder;target=$targetPath;
 installerSha256=(Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant();verifiedFiles=$manifest.files.Count;
 node=$nodeVersion;extractExitCode=$first;existingDirectoryRefused=($repeat -ne 0);unchangedAfterRefusal=$true;build=$manifest} |
 ConvertTo-Json -Depth 7 | Set-Content -LiteralPath $reportPath -Encoding utf8
Write-Output $reportPath
