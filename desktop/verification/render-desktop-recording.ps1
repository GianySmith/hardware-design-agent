param(
  [Parameter(Mandatory=$true)][string]$CaptureFolder,
  [Parameter(Mandatory=$true)][string]$OutputFolder,
  [string]$CaseReplayVideo
)
$ErrorActionPreference = 'Stop'
$capture = (Resolve-Path -LiteralPath $CaptureFolder).Path
$output = [IO.Path]::GetFullPath($OutputFolder)
if (Test-Path -LiteralPath $output) { throw '请选择新的视频输出目录' }
$ffmpeg = (Get-Command ffmpeg.exe -ErrorAction Stop).Source
Add-Type -AssemblyName System.Drawing
$scenes = @(
  @{ file='01-workspace.jpg'; seconds=5; instruction='打开已经保存的 RC 设计计划' }
  @{ file='02-review.jpg'; seconds=8; instruction='核对需求、位号、料号和板框尺寸' }
  @{ file='03-approved.jpg'; seconds=5; instruction='勾选核对，启用生成按钮' }
  @{ file='04-running.jpg'; seconds=4; instruction='确认计划，启动本次工程生成' }
  @{ file='05-creating.jpg'; seconds=5; instruction='实时记录显示嘉立创创建空工程' }
  @{ file='06-wiring.jpg'; seconds=6; instruction='读取真实引脚，放置器件并补齐连线' }
  @{ file='07-routing.jpg'; seconds=7; instruction='生成 PCB，自动布线，再关闭重开复验' }
  @{ file='08-pcb.jpg'; seconds=8; instruction='查看 PCB、布线和制造校验结果' }
  @{ file='09-schematic.jpg'; seconds=7; instruction='查看从已保存原理图导出的预览' }
)
foreach($scene in $scenes) {
  if(-not (Test-Path -LiteralPath (Join-Path $capture $scene.file) -PathType Leaf)) { throw ('缺少实际操作画面 ' + $scene.file) }
}
New-Item -ItemType Directory -Path (Join-Path $output 'frames') | Out-Null
$header = [Drawing.Font]::new('Microsoft YaHei UI', 28, [Drawing.FontStyle]::Bold, [Drawing.GraphicsUnit]::Pixel)
$label = [Drawing.Font]::new('Microsoft YaHei UI', 23, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
$fg = [Drawing.SolidBrush]::new([Drawing.Color]::White)
$muted = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(193, 210, 232))
try {
  $list = for($i=0; $i -lt $scenes.Count; $i++) {
    $scene = $scenes[$i]
    $shot = [Drawing.Image]::FromFile((Join-Path $capture $scene.file))
    $frame = [Drawing.Bitmap]::new(1600, 1100)
    $g = [Drawing.Graphics]::FromImage($frame)
    $filename = ('frames/{0:00}.png' -f ($i+1))
    try {
      $g.Clear([Drawing.Color]::FromArgb(15, 28, 48))
      $g.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
      $g.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.DrawString($scene.instruction, $header, $fg, 47, 28)
      $ratio = [Math]::Min(1506/$shot.Width, 927/$shot.Height)
      $width = [float]($shot.Width * $ratio)
      $height = [float]($shot.Height * $ratio)
      $g.DrawImage($shot, [Drawing.RectangleF]::new((1600-$width)/2, 87, $width, $height))
      $g.DrawString('Preview.6 实际桌面操作 · 载入存档模型计划 · 已压缩等待时间', $label, $muted, 47, 1037)
      $frame.Save((Join-Path $output $filename), [Drawing.Imaging.ImageFormat]::Png)
    } finally { $g.Dispose(); $frame.Dispose(); $shot.Dispose() }
    "file '$filename'"
    "duration $($scene.seconds)"
  }
} finally { $header.Dispose(); $label.Dispose(); $fg.Dispose(); $muted.Dispose() }
$list += "file 'frames/09.png'"
$list | Set-Content -LiteralPath (Join-Path $output 'frames.txt') -Encoding ascii
$video = Join-Path $output 'desktop-rc-operation.mp4'
$duration = ($scenes.seconds | Measure-Object -Sum).Sum
& $ffmpeg -hide_banner -loglevel error -n -f concat -safe 1 -i (Join-Path $output 'frames.txt') -t $duration -vf 'fps=25,format=yuv420p' -c:v libx264 -crf 20 -movflags +faststart $video
if ($LASTEXITCODE -ne 0) { throw '视频编码失败' }
if ($CaseReplayVideo) {
  $replay = (Resolve-Path -LiteralPath $CaseReplayVideo).Path
  $combined = Join-Path $output 'desktop-demo.mp4'
  # The first 36 seconds of the companion replay cover the new board already shown above.
  $combine = '[0:v]setsar=1[desktop];[1:v]pad=1600:1100:0:100:color=0x0F1C30,setsar=1[cases];[desktop][cases]concat=n=2:v=1:a=0[out]'
  & $ffmpeg -hide_banner -loglevel error -n -i $video -ss 36 -i $replay -filter_complex $combine -map '[out]' -c:v libx264 -crf 20 -movflags +faststart $combined
  if ($LASTEXITCODE -ne 0) { throw '桌面和三例回放无法合并' }
  $video = $combined
}
Get-Item -LiteralPath $video
