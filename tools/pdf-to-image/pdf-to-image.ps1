<#
  Converts one PDF to PNG or JPG images, one image per page.
  Called by the right-click menu that install.ps1 adds. Everything runs on this
  machine through the PDF renderer built into Windows 10/11; no network access.

  Needs Windows PowerShell 5.1 (powershell.exe), not PowerShell 7 (pwsh.exe).
  Keep this file UTF-8 with BOM: 5.1 misreads the Thai text without it.
#>
param(
    [string]$Path,
    [ValidateSet('png', 'jpg')][string]$Format = 'png',
    [ValidateRange(36, 1200)][int]$Dpi = 300,
    [ValidateRange(1, 100)][int]$JpgQuality = 92
)

$ErrorActionPreference = 'Stop'
$MaxSidePixels = 10000   # A1 at 300 DPI still fits; larger pages are scaled down

# First name that is free: "name.png", then "name (2).png", "name (3).png" ...
function Get-FreePath([string]$Directory, [string]$Name, [string]$Extension) {
    $candidate = [IO.Path]::Combine($Directory, $Name + $Extension)
    for ($n = 2; [IO.File]::Exists($candidate) -or [IO.Directory]::Exists($candidate); $n++) {
        $candidate = [IO.Path]::Combine($Directory, "$Name ($n)$Extension")
    }
    $candidate
}

# One page: an image beside the PDF. Several pages: a folder named after the PDF.
function Get-OutputPlan([string]$PdfPath, [int]$PageCount, [string]$Extension) {
    $directory = [IO.Path]::GetDirectoryName($PdfPath)
    # Windows drops trailing spaces and dots from folder names
    $name = [IO.Path]::GetFileNameWithoutExtension($PdfPath).TrimEnd(' ', '.')
    if (-not $name) { $name = 'PDF' }

    if ($PageCount -eq 1) {
        return [pscustomobject]@{ Folder = $null; Files = @(Get-FreePath $directory $name $Extension) }
    }
    $folder = Get-FreePath $directory $name ''
    $digits = [Math]::Max(2, "$PageCount".Length)
    $files = foreach ($i in 1..$PageCount) {
        [IO.Path]::Combine($folder, $name + '-' + "$i".PadLeft($digits, '0') + $Extension)
    }
    [pscustomobject]@{ Folder = $folder; Files = @($files) }
}

# Page sizes from Windows are in 1/96 inch
function Get-PixelWidth([double]$Width, [double]$Height, [int]$Dpi, [int]$MaxSide) {
    $scale = [Math]::Min($Dpi / 96, $MaxSide / [Math]::Max($Width, $Height))
    [int][Math]::Max(1, [Math]::Round($Width * $scale))
}

# PowerShell 5.1 has no await: turn the WinRT operation into a .NET task and wait
function Wait-WinRt($Operation, [Type]$ResultType) {
    $kind = if ($ResultType) { 'IAsyncOperation`1' } else { 'IAsyncAction' }
    $asTask = [WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq $kind
    } | Select-Object -First 1
    if ($ResultType) { $asTask = $asTask.MakeGenericMethod($ResultType) }
    $task = $asTask.Invoke($null, @($Operation))
    [void]$task.Wait()
    if ($ResultType) { $task.Result }
}

function Read-PageBitmap($Page, [int]$Width) {
    $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
    $options.DestinationWidth = [uint32]$Width
    $options.IsIgnoringHighContrast = $true
    $buffer = New-Object IO.MemoryStream
    $target = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($buffer)
    Wait-WinRt ($Page.RenderToStreamAsync($target, $options))
    $buffer.Position = 0
    New-Object Drawing.Bitmap($buffer)   # the bitmap keeps using $buffer
}

function Save-Page($Page, [string]$OutFile) {
    $size = $Page.Size
    $width = Get-PixelWidth $size.Width $size.Height $Dpi $MaxSidePixels
    $source = $null; $image = $null; $graphics = $null; $file = $null
    try {
        $source = Read-PageBitmap $Page $width
        if ([Math]::Abs($source.Width - $width) -gt 1) {
            # Display scaling changed the size Windows produced; ask again, corrected
            $corrected = [int][Math]::Max(1, [Math]::Round($width * $width / $source.Width))
            $source.Dispose()
            $source = Read-PageBitmap $Page $corrected
        }
        $image = New-Object Drawing.Bitmap($source.Width, $source.Height, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
        # Record the true DPI, so Word inserts the image at the page's real size
        $trueDpi = [single]($source.Width / ($size.Width / 96))
        $image.SetResolution($trueDpi, $trueDpi)
        $graphics = [Drawing.Graphics]::FromImage($image)
        $graphics.Clear([Drawing.Color]::White)
        $graphics.DrawImage($source, (New-Object Drawing.Rectangle(0, 0, $source.Width, $source.Height)))

        # CreateNew refuses to overwrite an existing file
        $file = New-Object IO.FileStream($OutFile, [IO.FileMode]::CreateNew)
        $script:created.Add($OutFile)
        if ($Format -eq 'png') {
            $image.Save($file, [Drawing.Imaging.ImageFormat]::Png)
        } else {
            $jpeg = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
            $settings = New-Object Drawing.Imaging.EncoderParameters(1)
            $settings.Param[0] = New-Object Drawing.Imaging.EncoderParameter([Drawing.Imaging.Encoder]::Quality, [long]$JpgQuality)
            $image.Save($file, $jpeg, $settings)
        }
    } finally {
        foreach ($item in $file, $graphics, $image, $source) { if ($item) { $item.Dispose() } }
    }
}

function Convert-Pdf {
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    [void][Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]
    [void][Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType=WindowsRuntime]

    $script:created = New-Object 'Collections.Generic.List[string]'
    $folder = $null
    # Readable even while the PDF is open in Acrobat
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $pdfFile = New-Object IO.FileStream($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        $stream = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($pdfFile)
        $pdf = Wait-WinRt ([Windows.Data.Pdf.PdfDocument]::LoadFromStreamAsync($stream)) ([Windows.Data.Pdf.PdfDocument])
        $plan = Get-OutputPlan $Path $pdf.PageCount ".$Format"
        if ($plan.Folder) {
            [void][IO.Directory]::CreateDirectory($plan.Folder)
            $folder = $plan.Folder
        }
        for ($i = 0; $i -lt $pdf.PageCount; $i++) {
            $page = $pdf.GetPage([uint32]$i)
            try { Save-Page $page $plan.Files[$i] }
            finally { try { ([IDisposable]$page).Dispose() } catch { } }
        }
    } catch {
        # Leave no half-finished set behind; removes only what this run created
        foreach ($f in $script:created) { try { [IO.File]::Delete($f) } catch { } }
        if ($folder) { try { [IO.Directory]::Delete($folder) } catch { } }
        throw
    } finally {
        $pdfFile.Dispose()
    }
}

function Get-ErrorText($ErrorRecord) {
    $e = $ErrorRecord.Exception.GetBaseException()
    if ($e.HResult -eq -2147023573) {   # 0x8007052B, wrong password
        return 'ไฟล์นี้ติดรหัสผ่าน กรุณาบันทึกเป็นไฟล์ที่ไม่มีรหัสผ่านก่อน แล้วลองใหม่'
    }
    $e.Message
}

# Dot-sourcing (". .\pdf-to-image.ps1") loads the functions without converting
if ($MyInvocation.InvocationName -eq '.') { return }

try {
    if (-not $Path) { throw 'ไม่ได้ระบุไฟล์ PDF' }
    Convert-Pdf
} catch {
    $text = "แปลงไฟล์ไม่สำเร็จ`n$Path`n`n" + (Get-ErrorText $_)
    Add-Type -AssemblyName System.Windows.Forms
    [void][Windows.Forms.MessageBox]::Show($text, 'แปลง PDF เป็นรูปภาพ', 'OK', 'Error')
    exit 1
}
