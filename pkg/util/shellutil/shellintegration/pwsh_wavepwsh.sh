# We source this file with -NoExit -File
$env:PATH = {{.WSHBINDIR_PWSH}} + "{{.PATHSEP}}" + $env:PATH

# MOLTENTERM-PATCH (#318): the agent launchers first on PATH, after the user's profile (DS-SHELL-044); any other copy
# of the folder is dropped
$_moltenterm_agentbindir = {{.AGENTBINDIR_PWSH}}
if (Test-Path -LiteralPath $_moltenterm_agentbindir -PathType Container) {
    $env:MOLTENTERM_AGENTBINDIR = $_moltenterm_agentbindir
    $_moltenterm_rest = @($env:PATH -split [regex]::Escape("{{.PATHSEP}}") | Where-Object { $_ -ne "" -and $_ -ne $_moltenterm_agentbindir })
    $env:PATH = (@($_moltenterm_agentbindir) + $_moltenterm_rest) -join "{{.PATHSEP}}"
    Remove-Variable -Name _moltenterm_rest
}
Remove-Variable -Name _moltenterm_agentbindir

# Source dynamic script from wsh token
$waveterm_swaptoken_output = wsh token $env:WAVETERM_SWAPTOKEN pwsh 2>$null | Out-String
if ($waveterm_swaptoken_output -and $waveterm_swaptoken_output -ne "") {
    Invoke-Expression $waveterm_swaptoken_output
}
Remove-Variable -Name waveterm_swaptoken_output
Remove-Item Env:WAVETERM_SWAPTOKEN

# MOLTENTERM-PATCH (#2687): the agent accounts. The token above set the folder variable of the account this terminal
# starts on after the profile; the pin removes it for the default account, and says so for an account that is not set up
# on this computer. MOLTENTERM_PIN_<variable> is the folder, "-" to unset it, or "?" and the agent's name.
if ($env:MOLTENTERM_PINNED) {
    foreach ($_moltenterm_v in ($env:MOLTENTERM_PINNED -split ' ')) {
        if ($_moltenterm_v -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { continue }
        $_moltenterm_val = [Environment]::GetEnvironmentVariable("MOLTENTERM_PIN_$_moltenterm_v")
        if (-not $_moltenterm_val) { continue }
        if ($_moltenterm_val -eq '-') {
            Remove-Item -Path "Env:$_moltenterm_v" -ErrorAction SilentlyContinue
        } elseif ($_moltenterm_val.StartsWith('?')) {
            [Console]::Error.WriteLine("MoltenTerm: this terminal's $($_moltenterm_val.Substring(1)) account is not set up on this computer.")
        } else {
            [Environment]::SetEnvironmentVariable($_moltenterm_v, $_moltenterm_val)
        }
    }
    Remove-Variable -Name _moltenterm_v, _moltenterm_val -ErrorAction SilentlyContinue
}
# MOLTENTERM-PATCH-END (#2687)

# Load Wave completions
wsh completion powershell | Out-String | Invoke-Expression

if ($PSVersionTable.PSVersion.Major -lt 7) {
    return  # skip OSC setup entirely
}

if ($PSStyle.FileInfo.Directory -eq "`e[44;1m") {
    $PSStyle.FileInfo.Directory = "`e[34;1m"
}

$Global:_WAVETERM_SI_FIRSTPROMPT = $true

# shell integration
function Global:_waveterm_si_blocked {
    # Check if we're in tmux or screen
    return ($env:TMUX -or $env:STY -or $env:TERM -like "tmux*" -or $env:TERM -like "screen*")
}

function Global:_waveterm_si_osc7 {
    if (_waveterm_si_blocked) { return }
    
    # Percent-encode the raw path as-is (handles UNC, drive letters, etc.)
    $encoded_pwd = [System.Uri]::EscapeDataString($PWD.Path)
    
    # OSC 7 - current directory
    Write-Host -NoNewline "`e]7;file://localhost/$encoded_pwd`a"
}

function Global:_waveterm_si_prompt {
    if (_waveterm_si_blocked) { return }
    
    if ($Global:_WAVETERM_SI_FIRSTPROMPT) {
		# not sending uname
		       $shellversion = $PSVersionTable.PSVersion.ToString()
		       Write-Host -NoNewline "`e]16162;M;{`"shell`":`"pwsh`",`"shellversion`":`"$shellversion`",`"integration`":false}`a"
        $Global:_WAVETERM_SI_FIRSTPROMPT = $false
    }
    
    _waveterm_si_osc7
}

# Add the OSC 7 call to the prompt function
if (Test-Path Function:\prompt) {
    $global:_waveterm_original_prompt = $function:prompt
    function Global:prompt {
        _waveterm_si_prompt
        & $global:_waveterm_original_prompt
    }
} else {
    function Global:prompt {
        _waveterm_si_prompt
        "PS $($executionContext.SessionState.Path.CurrentLocation)$('>' * ($nestedPromptLevel + 1)) "
    }
}