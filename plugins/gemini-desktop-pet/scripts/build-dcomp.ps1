# Rebuilds platform/win/dcomp-underlay.exe from the source beside it. Needs the .NET Framework 4 compiler and a Windows 10/11 SDK.
param([string]$Out)
$ErrorActionPreference='Stop'
$platform=Join-Path (Split-Path $PSScriptRoot) 'platform\win'
if(-not $Out){$Out=Join-Path $platform 'dcomp-underlay.exe'}
$framework=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$gac=Join-Path $env:WINDIR 'Microsoft.NET\assembly\GAC_MSIL'
function Find-Newest($folder,$name){
 $found=Get-ChildItem $folder -Recurse -Filter $name -ErrorAction Ignore|Where-Object FullName -NotMatch '\\Facade\\'|Sort-Object FullName|Select-Object -Last 1
 if(-not $found){throw "$name not found under $folder"}
 $found.FullName
}
$references=@(
 (Join-Path $framework 'System.Runtime.WindowsRuntime.dll'),(Join-Path $framework 'System.Numerics.dll'),
 (Find-Newest "$gac\System.Runtime" 'System.Runtime.dll'),(Find-Newest "$gac\System.Numerics.Vectors" 'System.Numerics.Vectors.dll'),
 (Find-Newest "${env:ProgramFiles(x86)}\Windows Kits\10\UnionMetadata" 'Windows.winmd'))
& "$framework\csc.exe" /nologo /optimize+ /platform:x64 /target:winexe "/out:$Out" ($references|ForEach-Object{"/r:$_"}) (Join-Path $platform 'dcomp-underlay.cs')
if($LASTEXITCODE){throw "csc failed: $LASTEXITCODE"}
