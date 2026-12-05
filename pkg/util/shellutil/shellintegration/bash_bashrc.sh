
# MOLTENTERM-PATCH (#750): the system bash prints "The default interactive shell is now zsh" in every new terminal
# unless this is set by the end of the startup files; a user who picked bash as the shell made that choice already.
export BASH_SILENCE_DEPRECATION_WARNING=1

# Source /etc/profile if it exists
if [ -f /etc/profile ]; then
    . /etc/profile
fi

WAVETERM_WSHBINDIR={{.WSHBINDIR}}

# after /etc/profile which is likely to clobber the path
export PATH="$WAVETERM_WSHBINDIR:$PATH"

# Source the dynamic script from wsh token
eval "$(wsh token "$WAVETERM_SWAPTOKEN" bash 2> /dev/null)"
unset WAVETERM_SWAPTOKEN

# Source the first of ~/.bash_profile, ~/.bash_login, or ~/.profile that exists
if [ -f ~/.bash_profile ]; then
    . ~/.bash_profile
elif [ -f ~/.bash_login ]; then
    . ~/.bash_login
elif [ -f ~/.profile ]; then
    . ~/.profile
fi

if [[ ":$PATH:" != *":$WAVETERM_WSHBINDIR:"* ]]; then
    export PATH="$WAVETERM_WSHBINDIR:$PATH"
fi
unset WAVETERM_WSHBINDIR

# MOLTENTERM-PATCH (#318): the agent launchers first on PATH, after the user's startup files, which often prepend
# ~/.local/bin, where Claude Code's installer puts claude (DS-SHELL-044); any other copy of the folder is dropped
_moltenterm_agentpath() {
  local dir={{.AGENTBINDIR}}
  [ -d "$dir" ] || return 0
  export MOLTENTERM_AGENTBINDIR="$dir"
  local rest=":$PATH:"
  while [[ "$rest" == *":$dir:"* ]]; do
    rest="${rest//":$dir:"/:}"
  done
  rest="${rest#:}"
  rest="${rest%:}"
  export PATH="$dir${rest:+:$rest}"
}
_moltenterm_agentpath
unset -f _moltenterm_agentpath

# MOLTENTERM-PATCH (#2687): the agent accounts. The swap token set the folder variable of the account this terminal
# starts on (CLAUDE_CONFIG_DIR, CODEX_HOME, KIMI_CODE_HOME) before the startup files, which may export their own; put it
# back after them. MOLTENTERM_PIN_<variable> is the folder, "-" to unset the variable (the default account), or "?" and
# the agent's name when the account is not set up on this computer. One line says what was replaced, once per terminal.
_moltenterm_account_say() {
    case " ${_MOLTENTERM_ACCOUNT_SAID:-} " in
        *" $1 "*) return 0 ;;
    esac
    _MOLTENTERM_ACCOUNT_SAID="${_MOLTENTERM_ACCOUNT_SAID:-} $1"
    printf 'MoltenTerm: %s\n' "$2" >&2
}
_moltenterm_accounts() {
    # Every expansion has a default: the developer's startup files may have set -u.
    [ -n "${MOLTENTERM_PINNED:-}" ] || return 0
    local v pin val cur
    for v in $MOLTENTERM_PINNED; do
        # The name is expanded indirectly below: only a variable name gets that far.
        case $v in ''|[0-9]*|*[!A-Za-z0-9_]*) continue ;; esac
        pin="MOLTENTERM_PIN_$v"
        val="${!pin:-}"
        [ -n "$val" ] || continue
        cur="${!v:-}"
        case "$val" in
            "-")
                if [ -n "$cur" ]; then
                    _moltenterm_account_say "$v" "$v from your startup files was removed: this terminal uses the default folder."
                fi
                unset "$v"
                ;;
            "?"*)
                _moltenterm_account_say "$v" "this terminal's ${val#\?} account is not set up on this computer."
                ;;
            *)
                if [ -n "$cur" ] && [ "$cur" != "$val" ]; then
                    _moltenterm_account_say "$v" "$v from your startup files was replaced by this terminal's account."
                fi
                export "$v=$val"
                ;;
        esac
    done
}
_moltenterm_accounts
unset -f _moltenterm_accounts _moltenterm_account_say

if type _init_completion &>/dev/null; then
  source <(wsh completion bash)
fi

# extdebug breaks bash-preexec semantics; bail out cleanly
if shopt -q extdebug; then
  # printf 'wave si: disabled (bash extdebug enabled)\n' >&2
  printf '\033]16162;M;{"integration":false}\007'
  return 0
fi

# Source bash-preexec for proper preexec/precmd hook support
if [ -z "${bash_preexec_imported:-}" ]; then
    _WAVETERM_SI_BASHRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    if [ -f "$_WAVETERM_SI_BASHRC_DIR/bash_preexec.sh" ]; then
        source "$_WAVETERM_SI_BASHRC_DIR/bash_preexec.sh"
    fi
    unset _WAVETERM_SI_BASHRC_DIR
fi

# Check if bash-preexec was successfully imported
if [ -z "${bash_preexec_imported:-}" ]; then
    # bash-preexec failed to import, disable shell integration
    printf '\033]16162;M;{"integration":false}\007'
    return 0
fi

_WAVETERM_SI_FIRSTPROMPT=1

# Wave Terminal Shell Integration
_waveterm_si_blocked() {
    [[ -n "$TMUX" || -n "$STY" || "$TERM" == tmux* || "$TERM" == screen* ]]
}

_waveterm_si_urlencode() {
    local s="$1"
    s="${s//%/%25}"
    s="${s// /%20}"
    s="${s//#/%23}"
    s="${s//\?/%3F}"
    s="${s//&/%26}"
    s="${s//;/%3B}"
    s="${s//+/%2B}"
    printf '%s' "$s"
}

_waveterm_si_osc7() {
    _waveterm_si_blocked && return
    local encoded_pwd=$(_waveterm_si_urlencode "$PWD")
    printf '\033]7;file://localhost%s\007' "$encoded_pwd"
}

_waveterm_si_precmd() {
    local _waveterm_si_status=$?
    _waveterm_si_blocked && return
    
    if [ "$_WAVETERM_SI_FIRSTPROMPT" -eq 1 ]; then
        local uname_info
        uname_info=$(uname -smr 2>/dev/null)
        printf '\033]16162;M;{"shell":"bash","shellversion":"%s","uname":"%s","integration":true}\007' "$BASH_VERSION" "$uname_info"
    else
        printf '\033]16162;D;{"exitcode":%d}\007' "$_waveterm_si_status"
    fi
    # OSC 7 sent on every prompt - bash has no chpwd hook for directory changes
    _waveterm_si_osc7
    printf '\033]16162;A\007'
    _WAVETERM_SI_FIRSTPROMPT=0
}

_waveterm_si_preexec() {
    _waveterm_si_blocked && return
    
    local cmd="$1"
    local cmd_length=${#cmd}
    if [ "$cmd_length" -gt 8192 ]; then
        cmd=$(printf '# command too large (%d bytes)' "$cmd_length")
    fi
    local cmd64
    cmd64=$(printf '%s' "$cmd" | base64 2>/dev/null | tr -d '\n\r')
    if [ -n "$cmd64" ]; then
        printf '\033]16162;C;{"cmd64":"%s"}\007' "$cmd64"
    else
        printf '\033]16162;C\007'
    fi
}

# Add our functions to the bash-preexec arrays
precmd_functions+=(_waveterm_si_precmd)
preexec_functions+=(_waveterm_si_preexec)

# MOLTENTERM-PATCH (#366): re-apply MoltenTerm's managed environment before each prompt and each command, from a file
# every MoltenTerm start rewrites, so a shell left open across an update catches up (DS-SHELL-074)
_moltenterm_refresh() {
    local _moltenterm_status=$?
    local _moltenterm_rdir _moltenterm_rmiss _moltenterm_rrest
    [ -r {{.MOLTENREFRESH}} ] && source {{.MOLTENREFRESH}}
    return $_moltenterm_status
}
precmd_functions+=(_moltenterm_refresh)
# a preexec hook's status is never the command's: bash-preexec skips the command when it is not 0 (extdebug)
_moltenterm_refresh_preexec() {
    _moltenterm_refresh
    return 0
}
preexec_functions+=(_moltenterm_refresh_preexec)