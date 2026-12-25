<#
  Adds (or with -Uninstall removes) the right-click menu for PDF files, for the
  current user only. Touches one folder and one registry key; no admin rights.
  Keep this file UTF-8 with BOM: PowerShell 5.1 misreads the Thai text without it.
#>
param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$title = 'แปลง PDF เป็นรูปภาพ'
$key = 'Software\Classes\SystemFileAssociations\.pdf\shell\JuraToolsPdfToImage'

if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    Write-Host 'PowerShell is restricted by policy on this computer. Please ask your IT team.'
    exit 1
}
Add-Type -AssemblyName System.Windows.Forms

try {
    $folder = Join-Path $env:LOCALAPPDATA 'JuraTools\pdf-to-image'
    $script = Join-Path $folder 'pdf-to-image.ps1'

    if ($Uninstall) {
        [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($key, $false)
        if (Test-Path -LiteralPath $script) { Remove-Item -LiteralPath $script }
        if ((Test-Path -LiteralPath $folder) -and -not (Get-ChildItem -LiteralPath $folder -Force)) {
            Remove-Item -LiteralPath $folder
        }
        [void][Windows.Forms.MessageBox]::Show('ถอนการติดตั้งแล้ว', $title, 'OK', 'Information')
        exit 0
    }

    # Fails here, before anything is written, if this Windows has no PDF renderer
    [void][Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]

    [void](New-Item -ItemType Directory -Force -Path $folder)
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'pdf-to-image.ps1') -Destination $script -Force

    function Set-Key([string]$SubKey, [hashtable]$Values) {
        $k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($SubKey)
        try { foreach ($name in $Values.Keys) { $k.SetValue($name, $Values[$name]) } }
        finally { $k.Close() }
    }

    # An empty SubCommands value makes Explorer show the nested "shell" key as a submenu
    Set-Key $key @{ MUIVerb = $title; SubCommands = '' }
    $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    foreach ($item in @('1png', 'png', 'PNG (คมชัด)'), @('2jpg', 'jpg', 'JPG (ไฟล์เล็ก)')) {
        $verb, $format, $label = $item
        $command = "`"$exe`" -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File `"$script`" -Format $format -Path `"%1`""
        Set-Key "$key\shell\$verb" @{ MUIVerb = $label }
        Set-Key "$key\shell\$verb\command" @{ '' = $command }
    }
    # Single quotes: PowerShell treats curly double quotes as string delimiters too
    $done = 'ติดตั้งแล้ว{0}{0}คลิกขวาที่ไฟล์ PDF แล้วเลือก “{1}”{0}บน Windows 11 เมนูอยู่ใน Show more options (Shift+F10)' -f "`n", $title
    [void][Windows.Forms.MessageBox]::Show($done, $title, 'OK', 'Information')
} catch {
    [void][Windows.Forms.MessageBox]::Show("ไม่สำเร็จ`n`n" + $_.Exception.Message, $title, 'OK', 'Error')
    exit 1
}
