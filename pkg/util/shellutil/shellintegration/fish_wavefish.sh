# this file is sourced with -C
# Add Wave binary directory to PATH
set -x PATH {{.WSHBINDIR}} $PATH

# MOLTENTERM-PATCH (#318): the agent launchers first on PATH (DS-SHELL-044); fish runs this (-C) after config.fish,
# which often prepends ~/.local/bin, where Claude Code's installer puts claude; any other copy of the folder is dropped
set -l _moltenterm_agentbindir {{.AGENTBINDIR_FISH}}
if test -d "$_moltenterm_agentbindir"
    set -gx MOLTENTERM_AGENTBINDIR $_moltenterm_agentbindir
    set -l _moltenterm_path
    for _moltenterm_entry in $PATH
        test "$_moltenterm_entry" = "$_moltenterm_agentbindir"; or set -a _moltenterm_path $_moltenterm_entry
    end
    set -gx PATH $_moltenterm_agentbindir $_moltenterm_path
end

# Source dynamic script from wsh token (the echo is to prevent fish from complaining about empty input)
wsh token "$WAVETERM_SWAPTOKEN" fish 2>/dev/null | source
set -e WAVETERM_SWAPTOKEN

# MOLTENTERM-PATCH (#2687): the agent accounts. The token above set the folder variable of the account this terminal
# starts on after config.fish; the pin removes it for the default account, and says so for an account that is not set up
# on this computer. MOLTENTERM_PIN_<variable> is the folder, "-" to unset it, or "?" and the agent's name.
if set -q MOLTENTERM_PINNED
    for _moltenterm_v in (string split ' ' -- $MOLTENTERM_PINNED)
        string match -rq '^[A-Za-z_][A-Za-z0-9_]*$' -- $_moltenterm_v; or continue
        set -l _moltenterm_pin MOLTENTERM_PIN_$_moltenterm_v
        set -q $_moltenterm_pin; or continue
        set -l _moltenterm_val $$_moltenterm_pin
        if test "$_moltenterm_val" = '-'
            set -e $_moltenterm_v
        else if test (string sub -l 1 -- "$_moltenterm_val") = '?'
            printf 'MoltenTerm: this terminal\'s %s account is not set up on this computer.\n' (string sub -s 2 -- "$_moltenterm_val") >&2
        else
            set -gx $_moltenterm_v $_moltenterm_val
        end
    end
end
# MOLTENTERM-PATCH-END (#2687)

# Load Wave completions
wsh completion fish | source

set -g _WAVETERM_SI_FIRSTPROMPT 1

# shell integration
function _waveterm_si_blocked
    # Check if we're in tmux or screen (using fish-native checks)
    set -q TMUX; or set -q STY; or string match -q 'tmux*' -- $TERM; or string match -q 'screen*' -- $TERM
end

function _waveterm_si_osc7
    _waveterm_si_blocked; and return
    # Use fish-native URL encoding
    set -l encoded_pwd (string escape --style=url -- "$PWD")
    printf '\033]7;file://localhost%s\007' $encoded_pwd
end

function _waveterm_si_prompt --on-event fish_prompt
    set -l _waveterm_si_status $status
    _waveterm_si_blocked; and return
    if test $_WAVETERM_SI_FIRSTPROMPT -eq 1
        set -l uname_info (uname -smr 2>/dev/null)
        printf '\033]16162;M;{"shell":"fish","shellversion":"%s","uname":"%s","integration":true}\007' $FISH_VERSION "$uname_info"
        # OSC 7 only sent on first prompt - chpwd hook handles directory changes
        _waveterm_si_osc7
    else
        printf '\033]16162;D;{"exitcode":%d}\007' $_waveterm_si_status
    end
    printf '\033]16162;A\007'
    set -g _WAVETERM_SI_FIRSTPROMPT 0
end

function _waveterm_si_preexec --on-event fish_preexec
    _waveterm_si_blocked; and return
    set -l cmd (string join -- ' ' $argv)
    set -l cmd_length (string length -- "$cmd")
    if test $cmd_length -gt 8192
        set -l cmd64 (printf '# command too large (%d bytes)' $cmd_length | base64 2>/dev/null | string replace -a '\n' '' | string replace -a '\r' '')
        printf '\033]16162;C;{"cmd64":"%s"}\007' "$cmd64"
    else
        set -l cmd64 (printf '%s' "$cmd" | base64 2>/dev/null | string replace -a '\n' '' | string replace -a '\r' '')
        if test -n "$cmd64"
            printf '\033]16162;C;{"cmd64":"%s"}\007' "$cmd64"
        else
            printf '\033]16162;C\007'
        end
    end
end

# Also update on directory change
function _waveterm_si_chpwd --on-variable PWD
    _waveterm_si_osc7
end

# MOLTENTERM-PATCH (#366): re-apply MoltenTerm's managed environment before each prompt and each command, from a file
# every MoltenTerm start rewrites, so a shell left open across an update catches up (DS-SHELL-074)
function _moltenterm_refresh --on-event fish_prompt --on-event fish_preexec
    set -l _moltenterm_status $status
    test -r {{.MOLTENREFRESH_FISH}}; and source {{.MOLTENREFRESH_FISH}}
    return $_moltenterm_status
end