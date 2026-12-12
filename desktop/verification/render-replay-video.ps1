param(
  [Parameter(Mandatory=$true)][string]$ReplayFolder,
  [Parameter(Mandatory=$true)][string]$OutputFolder,
  [string]$SchematicPreviews,
  [string]$ReleaseLabel
)
$ErrorActionPreference = 'Stop'
$replay = (Resolve-Path -LiteralPath $ReplayFolder).Path
$output = [IO.Path]::GetFullPath($OutputFolder)
if (Test-Path -LiteralPath $output) { throw '请选择新的输出目录' }
$record = Get-Content -LiteralPath (Join-Path $replay 'release-replay.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $ReleaseLabel) {
  $ReleaseLabel = if ($record.version) { $record.version + ' · ' + $record.sourceCommit.Substring(0, 7) } else { $record.sourceCommit.Substring(0, 7) }
}
$cases = $record.cases
if ($cases.new.status -ne 'pass' -or $cases.revision.status -ne 'pass' -or $cases.clarification.status -ne 'indeterminate') {
  throw '请先完成同版本的三个实测案例'
}
$has555 = $cases.'555-r7'.status -eq 'pass' -and $cases.'555-testpoint'.status -eq 'pass'
if (($cases.'555-r7' -or $cases.'555-testpoint') -and -not $has555) { throw '请先完成同版本的两项 555 改版' }
$ffmpeg = (Get-Command ffmpeg.exe -ErrorAction Stop).Source
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Path $output | Out-Null
$frames = Join-Path $output 'frames'
New-Item -ItemType Directory -Path $frames | Out-Null
$font = 'Microsoft YaHei UI'
$dark = '#111E31'
$muted = '#43546A'
$accent = '#2458CC'
$white = '#FFFFFF'

function Paint-Text($Canvas, [string]$Value, [float]$Size, [float]$X, [float]$Y, [float]$Width, [float]$Height, [string]$Color, [bool]$Strong=$false) {
  $style = if ($Strong) { [Drawing.FontStyle]::Bold } else { [Drawing.FontStyle]::Regular }
  $face = [Drawing.Font]::new($font, $Size, $style, [Drawing.GraphicsUnit]::Pixel)
  $brush = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($Color))
  try { $Canvas.DrawString($Value, $face, $brush, [Drawing.RectangleF]::new($X, $Y, $Width, $Height)) }
  finally { $brush.Dispose(); $face.Dispose() }
}

function Paint-Image($Canvas, [string]$Path, [float]$X, [float]$Y, [float]$Width, [float]$Height) {
  $image = [Drawing.Image]::FromFile($Path)
  try {
    $scale = [Math]::Min($Width / $image.Width, $Height / $image.Height)
    $w = [float]($image.Width * $scale)
    $h = [float]($image.Height * $scale)
    $Canvas.DrawImage($image, [Drawing.RectangleF]::new($X + ($Width - $w)/2, $Y + ($Height - $h)/2, $w, $h))
  } finally { $image.Dispose() }
}

function Add-Frame([int]$Number, [string]$Title, [scriptblock]$Body) {
  $image = [Drawing.Bitmap]::new(1600, 900)
  $g = [Drawing.Graphics]::FromImage($image)
  $rule = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($accent))
  try {
    $g.Clear([Drawing.ColorTranslator]::FromHtml($white))
    $g.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.FillRectangle($rule, 0, 0, 1600, 12)
    Paint-Text $g '许愿式硬件设计 Agent · 嘉立创 EDA 专业版' 26 65 44 1470 45 $accent $true
    Paint-Text $g $Title 56 65 99 1470 87 $dark $true
    & $Body $g
    Paint-Text $g "$ReleaseLabel 实测回放 · 规划使用存档的真实模型回复 · 实际工程由嘉立创 CLI 生成" 19 65 845 1470 34 $muted
    $image.Save((Join-Path $frames ('{0:00}.png' -f $Number)), [Drawing.Imaging.ImageFormat]::Png)
  } finally { $rule.Dispose(); $g.Dispose(); $image.Dispose() }
}

$newPlan = Get-Content -LiteralPath (Join-Path $replay 'new-plan/planning-record.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$revisionPlan = Get-Content -LiteralPath (Join-Path $replay 'revision-plan/planning-record.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$clarification = Get-Content -LiteralPath (Join-Path $replay 'clarification/planning-record.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$old = Get-Content -LiteralPath (Join-Path $cases.new.design 'verification.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$revised = Get-Content -LiteralPath (Join-Path $cases.revision.design 'verification.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$newSchematic = Join-Path $cases.new.design 'schematic.png'
$revisedSchematic = Join-Path $cases.revision.design 'schematic.png'
if ($SchematicPreviews) {
  $previews = (Resolve-Path -LiteralPath $SchematicPreviews).Path
  $newSchematic = Join-Path $previews 'new.png'
  $revisedSchematic = Join-Path $previews 'revision.png'
}
if ((Get-FileHash -LiteralPath $newSchematic).Hash -eq (Get-FileHash -LiteralPath $revisedSchematic).Hash) {
  throw '新建和换料后的原理图预览相同，请从实际工程重新导出图纸'
}
$logPath = Join-Path $replay 'execution.log'
$timeline = @()
if (Test-Path -LiteralPath $logPath) {
  $timeline = @(Get-Content -LiteralPath $logPath -Encoding UTF8 |
    Where-Object { $_ -match '创建空工程|从原理图导入器件与网络|启动嘉立创自动布线|重新打开后核对铜线' } |
    Select-Object -First 4 | ForEach-Object {
      $time = [DateTimeOffset]::Parse($_.Substring(0,24)).ToOffset([TimeSpan]::FromHours(8)).ToString('HH:mm:ss')
      $time + '  ' + $_.Substring(25)
    })
}

Add-Frame 1 '从功能需求到可编辑工程' {
  param($g)
  Paint-Text $g '输入需求 → 核对设计计划 → 嘉立创创建和布线 → 重开复验与制造导出' 34 65 210 1470 65 $accent $true
  Paint-Text $g $newPlan.requirement 35 65 320 1450 435 $dark
}
Add-Frame 2 '确认计划后，从空工程生成 RC 板' {
  param($g)
  $parts = $newPlan.plan.components | ForEach-Object { "$($_.ref)  $($_.lcsc)" }
  $nets = $newPlan.plan.nets | ForEach-Object { "$($_.name)   $($_.pins -join '、')" }
  Paint-Text $g ($parts -join '    ') 34 65 215 1470 80 $accent $true
  Paint-Text $g ($nets -join "`n") 30 65 310 655 300 $dark
  if ($timeline.Count) {
    Paint-Text $g ($timeline -join "`n") 26 65 510 600 250 $muted
  } else {
    Paint-Text $g '创建空工程、放置器件、写导线和标签、导入 PCB、自动布线' 28 65 720 1470 94 $muted
  }
  Paint-Image $g $newSchematic 700 303 820 395
}
Add-Frame 3 '重开工程核对实际结果' {
  param($g)
  $pcb = $old.pcbResult.reopenedInspection
  $actual = "$($pcb.copper.Count) 段铜线`n飞线 $($pcb.ratlines.total) · DRC 违规 $($pcb.drc.totalCount)"
  Paint-Image $g (Join-Path $cases.new.design 'pcb.png') 65 220 940 540
  Paint-Text $g $actual 33 1030 238 490 142 $accent $true
  Paint-Text $g '原理图 ERC 错误与警告均为 0。网表、板框、BOM、Gerber 与通孔钻孔已核对。' 30 1030 402 490 360 $dark
}
Add-Frame 4 '同一块板换成 20 kΩ' {
  param($g)
  $hzBefore = $revised.engineResult.metrics.before.nominalHz
  $hzAfter = $revised.engineResult.metrics.after.nominalHz
  Paint-Text $g $revisionPlan.requirement 28 65 205 1470 154 $dark
  Paint-Text $g "BOM  C176465 → C58594`n保留 $($cases.revision.copperPreserved) 段铜线、布局与板框" 34 65 416 710 170 $accent $true
  Paint-Text $g ('理想空载截止频率 {0:F2} → {1:F2} Hz' -f $hzBefore,$hzAfter) 27 65 640 740 81 $muted
  Paint-Image $g $revisedSchematic 790 379 720 376
}
Add-Frame 5 '缺少参数时列出补充问题' {
  param($g)
  Paint-Text $g $clarification.requirement 31 65 201 1470 105 $accent $true
  Paint-Text $g ($cases.clarification.questions -join "`n`n") 27 65 329 1470 422 $dark
  Paint-Text $g '任务状态为待确认，当前只保存规划记录。' 25 65 760 1460 61 $muted
}
$endFrame = 6
$duration = @(12,12,12,15,13,8)
if ($has555) {
  $basePreview = Join-Path $replay '555-baseline/pcb.png'
  $replacement555 = Get-Content -LiteralPath (Join-Path $cases.'555-r7'.design 'verification.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $testpoint555 = Get-Content -LiteralPath (Join-Path $cases.'555-testpoint'.design 'verification.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  Add-Frame 6 '555 呼吸灯板在原布局上换料' {
    param($g)
    $before = $replacement555.engineResult.breathingMetrics.before
    $after = $replacement555.engineResult.breathingMetrics.after
    Paint-Text $g 'R7 从 33 kΩ 换为同封装 47 kΩ' 32 65 220 1470 45 $dark
    Paint-Text $g ('名义载波 {0:F1} → {1:F1} Hz' -f $before.pwmCarrierHz,$after.pwmCarrierHz) 42 65 295 705 120 $accent $true
    Paint-Text $g "保留 $($cases.'555-r7'.copperPreserved) 段铜线、$($cases.'555-r7'.viasPreserved) 个过孔`n重开后飞线 0、DRC 违规 0" 28 65 529 670 170 $dark
    Paint-Image $g (Join-Path $cases.'555-r7'.design 'pcb.png') 755 310 780 452
  }
  Add-Frame 7 '新增测试点，只在 SLOW_CTRL 局部布线' {
    param($g)
    Paint-Text $g '改版前' 31 65 213 665 55 $dark $true
    Paint-Text $g 'TP1 接入后的 PCB' 31 814 213 720 55 $dark $true
    Paint-Image $g $basePreview 65 266 700 382
    Paint-Image $g (Join-Path $cases.'555-testpoint'.design 'pcb.png') 814 266 720 382
    $final = $testpoint555.pcbResult.reopenedInspection
    $drills = @($testpoint555.pcbResult.manufacturing.files | Where-Object name -Match '\.drl$').Count
    Paint-Text $g "保留 $($cases.'555-testpoint'.copperPreserved) 段旧铜线及 $($cases.'555-testpoint'.viasPreserved) 个旧过孔，新增 $($cases.'555-testpoint'.addedCopper) 段铜线及 $($cases.'555-testpoint'.addedVias) 个过孔" 29 65 675 1470 58 $accent $true
    Paint-Text $g "重开后飞线 $($final.ratlines.total)、DRC 违规 $($final.drc.totalCount)，已核对 $drills 份钻孔文件" 27 65 747 1470 65 $dark
  }
  $duration = @(12,12,12,15,13,14,15,8)
  $endFrame = 8
}
Add-Frame $endFrame '案例与运行证据' {
  param($g)
  $subjects = if ($has555) { '新建 RC 板、缺参数处理、两块板的增量改版' } else { '新建 RC 板、同板换料、缺参数处理' }
  Paint-Text $g $subjects 46 65 250 1450 105 $accent $true
  Paint-Text $g "Windows 独立应用、复跑命令、可编辑工程及检查记录见项目 README。`n`n#嘉立创EDA AI生态热身赛" 35 65 385 1455 360 $dark
}

$concat = foreach ($i in 1..$endFrame) {
  "file 'frames/{0:00}.png'" -f $i
  "duration $($duration[$i-1])"
}
$concat += ("file 'frames/{0:00}.png'" -f $endFrame)
$concat | Set-Content -LiteralPath (Join-Path $output 'frames.txt') -Encoding ascii
$video = Join-Path $output 'hardware-agent-replay.mp4'
$seconds = ($duration | Measure-Object -Sum).Sum
& $ffmpeg -hide_banner -loglevel error -n -f concat -safe 1 -i (Join-Path $output 'frames.txt') -t $seconds -vf 'fps=25,format=yuv420p' -c:v libx264 -crf 19 -movflags +faststart $video
if ($LASTEXITCODE -ne 0) { throw '视频编码失败' }
Get-Item -LiteralPath $video
