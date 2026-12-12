param([string]$NodeExe = '', [string]$Output = '',
 [ValidatePattern('^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$')][string]$Version = '0.1.0-preview')
$ErrorActionPreference = 'Stop'
$sourceRoot = Split-Path -Parent $PSScriptRoot
if (-not $NodeExe) { $NodeExe = (Get-Command node.exe -ErrorAction Stop).Source }
$runtimeVersion = (& $NodeExe --version).Trim()
if ($runtimeVersion -ne 'v24.18.0') { throw '当前打包清单及许可对应 Node v24.18.0，请指定该版本的 NodeExe。' }
if (-not $Output) { $Output = Join-Path $PSScriptRoot ('dist\build-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
$outputPath = [IO.Path]::GetFullPath($Output)
if (Test-Path -LiteralPath $outputPath) { throw '输出目录已存在，请指定新的输出目录。' }
$license = Join-Path $PSScriptRoot 'vendor\Node-LICENSE.txt'
if (-not (Test-Path -LiteralPath $license)) { throw '缺少 Node 完整许可文件，请先按 desktop/README.md 下载。' }
New-Item -ItemType Directory -Path $outputPath | Out-Null
foreach ($folder in @('runtime','ui','app','app\desktop','app\eda-generation','app\eda-acceptance','app\eda-generation\examples','licenses')) {
 New-Item -ItemType Directory -Path (Join-Path $outputPath $folder) | Out-Null
}
Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $outputPath 'runtime\node.exe')
Copy-Item -LiteralPath $license -Destination (Join-Path $outputPath 'licenses\Node-LICENSE.txt')
Copy-Item -LiteralPath (Join-Path $sourceRoot 'LICENSE') -Destination (Join-Path $outputPath 'LICENSE.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'THIRD-PARTY.md') -Destination (Join-Path $outputPath 'licenses\THIRD-PARTY.md')
Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'ui') -Filter '*.xaml' | Copy-Item -Destination (Join-Path $outputPath 'ui')
foreach ($folder in @('desktop','eda-generation','eda-acceptance')) {
 Get-ChildItem -LiteralPath (Join-Path $sourceRoot $folder) -Filter '*.ts' | Where-Object Name -NotLike '*.test.ts' | Copy-Item -Destination (Join-Path $outputPath ('app\' + $folder))
}
foreach ($file in @('rc-filter.txt','rc-revision.txt','rc-add-test-point.json','incomplete-filter.txt','unsupported-revision.txt','breathing-metrics.ts')) {
 Copy-Item -LiteralPath (Join-Path $sourceRoot ('eda-generation\examples\' + $file)) -Destination (Join-Path $outputPath 'app\eda-generation\examples')
}
Copy-Item -LiteralPath (Join-Path $sourceRoot 'eda-generation\examples\rc-generated') -Destination (Join-Path $outputPath 'app\eda-generation\examples\rc-generated') -Recurse
$framework = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
$references = @('System.dll','System.Core.dll','System.Xml.dll','System.Xaml.dll','System.Web.Extensions.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Security.dll',
 'WPF\WindowsBase.dll','WPF\PresentationCore.dll','WPF\PresentationFramework.dll')
$compileArgs = @('/nologo','/target:winexe','/platform:x64','/utf8output',('/out:' + (Join-Path $outputPath 'HardwareDesignAgent.exe')),
 ('/win32manifest:' + (Join-Path $PSScriptRoot 'app.manifest')))
foreach ($reference in $references) { $compileArgs += '/reference:' + (Join-Path $framework $reference) }
$compileArgs += Join-Path $PSScriptRoot 'HardwareDesignAgent.cs'
& $compiler @compileArgs
if ($LASTEXITCODE -ne 0) { throw '桌面程序编译失败，保留输出供检查。' }
$nodeHash = (Get-FileHash -LiteralPath (Join-Path $outputPath 'runtime\node.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
@'
硬件设计 Agent · Windows 开发预览版

双击 HardwareDesignAgent.exe 启动。无需安装 Node 或 Codex。
需要本机已安装支持 CLI 的嘉立创 EDA 专业版，规划时使用你配置的模型 API。

1. 在“模型与环境”设置密钥、客户端位置与设计保存位置。
2. 填写需求或载入 RC 示例需求，生成并核对计划。
3. 勾选已核对，再执行生成。完成后可预览图纸、打开嘉立创工程及制造资料。
4. 修改已有设计时，选择已保存的 design.json，再填写换料或增加测试点的需求。
5. 新建任务中断后，在“打开生成任务”选择该次执行的 task.json，再点击“继续上次生成”。

桌面模型联测已覆盖 RC 双层板和同封装换料。新增测试点已通过结构化计划的本地布线和复验。复杂拓扑变化、仿真和实物频响仍待验证。
“查看示例成品”展示随包保存的历史实测结果，不代表本次新运行。
密钥默认只在本次会话使用；选择记住时仅以当前 Windows 账户加密形式保存。
许可和来源见 LICENSE.txt 及 licenses 文件夹。#嘉立创EDA AI生态热身赛
'@ | Set-Content -LiteralPath (Join-Path $outputPath '使用说明.txt') -Encoding utf8
$payload = @(Get-ChildItem -LiteralPath $outputPath -Recurse -File -Force | Sort-Object FullName | ForEach-Object {
 @{ path=$_.FullName.Substring($outputPath.Length+1).Replace('\','/'); sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
})
$sourceStatus = @(& git -C $sourceRoot status --porcelain)
$buildInfo = @{ schemaVersion=2; version=$Version; builtAt=(Get-Date).ToUniversalTime().ToString('o'); node=$runtimeVersion;
 nodeSha256=$nodeHash; platform='win-x64'; sourceBaseCommit=(& git -C $sourceRoot rev-parse HEAD); sourceDirty=($sourceStatus.Count -gt 0); files=$payload }
$buildInfo | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $outputPath 'build-info.json') -Encoding utf8
Write-Output $outputPath
