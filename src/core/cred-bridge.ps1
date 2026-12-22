param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('read', 'write', 'protect', 'unprotect')]
    [string]$Action,

    [string]$TargetName = '',
    [string]$UserName = ''
)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if ($Action -eq 'read' -or $Action -eq 'write') {
    Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class WinCredBridge
{
    public const uint CRED_TYPE_GENERIC = 1;
    public const uint CRED_PERSIST_LOCAL_MACHINE = 2;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL
    {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr credentialPtr);

    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite([In] ref CREDENTIAL userCredential, [In] uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
    private static extern void CredFree([In] IntPtr buffer);

    public static string ReadGenericUtf8(string targetName)
    {
        IntPtr credPtr = IntPtr.Zero;
        if (!CredRead(targetName, CRED_TYPE_GENERIC, 0, out credPtr))
        {
            int err = Marshal.GetLastWin32Error();
            if (err == 1168) return null; // ERROR_NOT_FOUND
            throw new System.ComponentModel.Win32Exception(err, "CredReadW failed: " + err);
        }
        try
        {
            CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
            if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0)
            {
                return "";
            }
            byte[] bytes = new byte[cred.CredentialBlobSize];
            Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);
            return Encoding.UTF8.GetString(bytes);
        }
        finally
        {
            if (credPtr != IntPtr.Zero) CredFree(credPtr);
        }
    }

    public static void WriteGenericUtf8(string targetName, string userName, string payloadUtf8)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(payloadUtf8);
        IntPtr blobPtr = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, blobPtr, bytes.Length);
            CREDENTIAL cred = new CREDENTIAL
            {
                Flags = 0,
                Type = CRED_TYPE_GENERIC,
                TargetName = targetName,
                Comment = null,
                CredentialBlobSize = (uint)bytes.Length,
                CredentialBlob = blobPtr,
                Persist = CRED_PERSIST_LOCAL_MACHINE,
                AttributeCount = 0,
                Attributes = IntPtr.Zero,
                TargetAlias = null,
                UserName = userName
            };
            if (!CredWrite(ref cred, 0))
            {
                int err = Marshal.GetLastWin32Error();
                throw new System.ComponentModel.Win32Exception(err, "CredWriteW failed: " + err);
            }
        }
        finally
        {
            Marshal.FreeHGlobal(blobPtr);
        }
    }
}
'@
}

try {
    $KnownTargets = @(
        @{ TargetName = 'gemini:antigravity-unified'; UserName = 'antigravity-unified' },
        @{ TargetName = 'gemini:antigravity'; UserName = 'antigravity' }
    )

    if ($Action -eq 'read') {
        $foundTarget = $null
        $foundUser = $null
        $val = $null

        if (-not [string]::IsNullOrWhiteSpace($TargetName)) {
            $val = [WinCredBridge]::ReadGenericUtf8($TargetName)
            if ($null -ne $val) {
                $foundTarget = $TargetName
                $matched = $KnownTargets | Where-Object { $_.TargetName -eq $TargetName } | Select-Object -First 1
                $foundUser = if (-not [string]::IsNullOrWhiteSpace($UserName)) { $UserName } elseif ($matched) { $matched.UserName } else { '' }
            }
        } else {
            foreach ($entry in $KnownTargets) {
                $candidate = [WinCredBridge]::ReadGenericUtf8($entry.TargetName)
                if ($null -ne $candidate -and -not [string]::IsNullOrWhiteSpace($candidate)) {
                    $val = $candidate
                    $foundTarget = $entry.TargetName
                    $foundUser = $entry.UserName
                    break
                }
            }
        }

        if ($null -eq $val) {
            Write-Output '{"ok":true,"found":false,"targetName":null,"userName":null,"payload":null}'
        } else {
            $res = @{ ok = $true; found = $true; targetName = $foundTarget; userName = $foundUser; payload = $val } | ConvertTo-Json -Compress -Depth 4
            Write-Output $res
        }
    } elseif ($Action -eq 'write') {
        $stdinText = [Console]::In.ReadToEnd()
        if ([string]::IsNullOrWhiteSpace($stdinText)) {
            throw 'Empty credential payload on stdin.'
        }
        $writeTarget = if (-not [string]::IsNullOrWhiteSpace($TargetName)) { $TargetName } else { 'gemini:antigravity-unified' }
        $matched = $KnownTargets | Where-Object { $_.TargetName -eq $writeTarget } | Select-Object -First 1
        $writeUser = if (-not [string]::IsNullOrWhiteSpace($UserName)) { $UserName } elseif ($matched) { $matched.UserName } else { 'antigravity-unified' }
        [WinCredBridge]::WriteGenericUtf8($writeTarget, $writeUser, $stdinText)
        $res = @{ ok = $true; targetName = $writeTarget; userName = $writeUser } | ConvertTo-Json -Compress
        Write-Output $res
    } elseif ($Action -eq 'protect') {
        Add-Type -AssemblyName System.Security
        $stdinText = [Console]::In.ReadToEnd()
        $plainBytes = [System.Text.Encoding]::UTF8.GetBytes($stdinText)
        $cipherBytes = [System.Security.Cryptography.ProtectedData]::Protect(
            $plainBytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser
        )
        $res = @{ ok = $true; data = [Convert]::ToBase64String($cipherBytes) } | ConvertTo-Json -Compress
        Write-Output $res
    } elseif ($Action -eq 'unprotect') {
        Add-Type -AssemblyName System.Security
        $b64 = ([Console]::In.ReadToEnd()).Trim()
        $cipherBytes = [Convert]::FromBase64String($b64)
        $plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
            $cipherBytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser
        )
        $plainText = [System.Text.Encoding]::UTF8.GetString($plainBytes)
        $res = @{ ok = $true; data = $plainText } | ConvertTo-Json -Compress -Depth 4
        Write-Output $res
    }
} catch {
    $errObj = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
    Write-Output $errObj
    exit 1
}
