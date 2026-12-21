' Inicia o servidor Ui24R Studio 100% em segundo plano (ZERO janela preta do CMD!)
' Evita abrir instancia duplicada caso o servidor ja esteja rodando.
Dim fso, shell, wmi, procs, p, alreadyRunning, scriptDir, rootDir, dataDir, logFile, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(scriptDir)
dataDir = rootDir & "\data"
If Not fso.FolderExists(dataDir) Then fso.CreateFolder(dataDir)
logFile = dataDir & "\server.log"

alreadyRunning = False
On Error Resume Next
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set procs = wmi.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name = 'node.exe'")
For Each p In procs
  If InStr(1, p.CommandLine, "server.js", 1) > 0 Then
    alreadyRunning = True
    Exit For
  End If
Next
On Error GoTo 0

If Not alreadyRunning Then
  shell.CurrentDirectory = rootDir
  cmd = "cmd.exe /c node """ & rootDir & "\server.js"" > """ & logFile & """ 2>&1"
  shell.Run cmd, 0, False
End If
