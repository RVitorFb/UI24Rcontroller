' Ui24R Offline Mixer - Inicializador estilo Aplicativo Desktop (ZERO servidor, ZERO janela CMD, SEM Edge)
Option Explicit

Dim fso, shell, baseDir, htmlPath, fileUrl, browserPath, candidates, i, cmd

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
htmlPath = fso.BuildPath(baseDir, "ui24r-offline.html")

If Not fso.FileExists(htmlPath) Then
    MsgBox "Arquivo nao encontrado:" & vbCrLf & htmlPath, vbCritical, "Ui24R Offline Mixer"
    WScript.Quit 1
End If

fileUrl = "file:///" & Replace(Replace(htmlPath, "\", "/"), " ", "%20")

' Prioriza Brave, Chrome, Opera GX, Opera e Vivaldi (nunca forca Microsoft Edge)
candidates = Array( _
    shell.ExpandEnvironmentStrings("%ProgramFiles%\BraveSoftware\Brave-Browser\Application\brave.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\BraveSoftware\Brave-Browser\Application\brave.exe"), _
    shell.ExpandEnvironmentStrings("%LocalAppData%\BraveSoftware\Brave-Browser\Application\brave.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramFiles%\Google\Chrome\Application\chrome.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"), _
    shell.ExpandEnvironmentStrings("%LocalAppData%\Google\Chrome\Application\chrome.exe"), _
    shell.ExpandEnvironmentStrings("%LocalAppData%\Programs\Opera GX\opera.exe"), _
    shell.ExpandEnvironmentStrings("%LocalAppData%\Programs\Opera\opera.exe"), _
    shell.ExpandEnvironmentStrings("%LocalAppData%\Vivaldi\Application\vivaldi.exe") _
)

browserPath = ""
For i = 0 To UBound(candidates)
    If fso.FileExists(candidates(i)) Then
        browserPath = candidates(i)
        Exit For
    End If
Next

If browserPath <> "" Then
    cmd = """" & browserPath & """ --app=""" & fileUrl & """ --start-maximized --autoplay-policy=no-user-gesture-required"
    shell.Run cmd, 1, False
Else
    ' Fallback: abre no navegador padrao do Windows
    shell.Run """" & fileUrl & """", 1, False
End If
