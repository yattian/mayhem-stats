# Draws the app icon (gold diamond on a dark tile, like the dashboard logo) as PNGs at each size.
# Run by scripts/make-icon.mjs, which packs them into build/icon.ico.
param([string]$OutDir)
Add-Type -AssemblyName System.Drawing
foreach ($size in 16, 24, 32, 48, 64, 256) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $r = [Math]::Max(2, $size * 0.2)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, $r * 2, $r * 2, 180, 90)
  $path.AddArc($size - $r * 2 - 1, 0, $r * 2, $r * 2, 270, 90)
  $path.AddArc($size - $r * 2 - 1, $size - $r * 2 - 1, $r * 2, $r * 2, 0, 90)
  $path.AddArc(0, $size - $r * 2 - 1, $r * 2, $r * 2, 90, 90)
  $path.CloseFigure()
  $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 20, 29, 41))), $path)
  $c = ($size - 1) / 2; $d = $size * 0.33
  $pts = [System.Drawing.PointF[]]@(
    (New-Object System.Drawing.PointF $c, ($c - $d)), (New-Object System.Drawing.PointF ($c + $d), $c),
    (New-Object System.Drawing.PointF $c, ($c + $d)), (New-Object System.Drawing.PointF ($c - $d), $c))
  $g.FillPolygon((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 217, 181, 108))), $pts)
  $g.Dispose()
  $bmp.Save((Join-Path $OutDir "$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}
