<#
.SYNOPSIS
  Key launcher for the two API credit pools (card api-credits-launch-smoke, gate G4).
  Reads ONE pool key from Windows Credential Manager and gives it to ONE child process: api-credits.mjs smoke.
.DESCRIPTION
  The key is set in the child's environment only. It is never set at User or Machine level, never in an argument, never in a file and never printed.
  Run: pwsh -NoProfile -File scripts/lib/api-credits-launch.ps1 -Pool A|B
  That prints a plan (pool, the call, the worst-case cost, the cap reading) and sends nothing. -Send makes the one live call.
  Store a key ONCE, by hand, not on a command line (a command line lands in the shell history):
    Control Panel > Credential Manager > Windows Credentials > Add a generic credential.
    Internet or network address: the key name (CCV3_ULTRA_API_KEY for pool A, CCV3_MAX_API_KEY for pool B). User name: any. Password: the key.
  Exit codes: 0 the child ran (its own exit code passes through), 2 bad use, 3 no credential, 4 the stored value is no key.
  -TestTarget reads a throwaway credential named CCV3_TEST_THROWAWAY_<digits> in place of the real one. It refuses -Send.
#>
param(
  [Parameter(Mandatory)][ValidateSet('A', 'B')][string]$Pool,
  [switch]$Send,
  [ValidatePattern('^CCV3_TEST_THROWAWAY_[0-9]+$')][string]$TestTarget
)
$ErrorActionPreference = 'Stop'

# A reason on stderr and an exit code. The reason names a target or a rule, never a value.
function Stop-Launch([int]$Code, [string]$Reason) { [Console]::Error.WriteLine("api-credits-launch: $Reason"); exit $Code }

$names = @{ A = 'CCV3_ULTRA_API_KEY'; B = 'CCV3_MAX_API_KEY' }
$keyName = $names[$Pool]
if ($Send -and $TestTarget) { Stop-Launch 2 '-TestTarget may not be used with -Send' }
$target = if ($TestTarget) { $TestTarget } else { $keyName }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CcvCredential {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public uint CredentialBlobSize; public IntPtr CredentialBlob;
    public uint Persist; public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredReadW(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr cred);
  // The blob bytes of a generic credential, or null when there is none.
  public static byte[] Read(string target) {
    IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) return null;
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      byte[] b = new byte[c.CredentialBlobSize];
      if (b.Length > 0) Marshal.Copy(c.CredentialBlob, b, 0, b.Length);
      return b;
    } finally { CredFree(p); }
  }
}
'@

$blob = [CcvCredential]::Read($target)
if ($null -eq $blob) { Stop-Launch 3 "no credential named $target" }
# Windows stores a typed password as UTF-16. A value that is not a key shape is refused with no byte shown.
$shape = '^sk-ant-[A-Za-z0-9_-]{20,}$'
$key = [Text.Encoding]::Unicode.GetString($blob)
if ($key -notmatch $shape) { $key = [Text.Encoding]::UTF8.GetString($blob) }
if ($key -notmatch $shape) { $key = $null; Stop-Launch 4 "the value of $target is not a key" }

$node = (Get-Command node -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot 'api-credits.mjs'
$childArgs = "`"$script`" smoke --pool $Pool --live" + $(if ($Send) { ' --send' } else { '' })
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $node
$psi.Arguments = $childArgs
$psi.UseShellExecute = $false
$psi.EnvironmentVariables[$keyName] = $key
$key = $null
$child = [System.Diagnostics.Process]::Start($psi)
$psi.EnvironmentVariables.Remove($keyName)
$child.WaitForExit()
exit $child.ExitCode
