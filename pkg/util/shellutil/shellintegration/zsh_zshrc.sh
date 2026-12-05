# add wsh to path, source dynamic script from wsh token
WAVETERM_WSHBINDIR={{.WSHBINDIR}}
export PATH="$WAVETERM_WSHBINDIR:$PATH"
source <(wsh token "$WAVETERM_SWAPTOKEN" zsh 2>/dev/null)
unset WAVETERM_SWAPTOKEN

# Source the original zshrc only if ZDOTDIR has not been changed
if [ "$ZDOTDIR" = "$WAVETERM_ZDOTDIR" ]; then
  [ -f ~/.zshrc ] && source ~/.zshrc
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

# MOLTENTERM-PATCH (#2687): the agent accounts. The swap token set the folder variable of the account this terminal
# starts on (CLAUDE_CONFIG_DIR, CODEX_HOME, KIMI_CODE_HOME) before the startup files, which may export their own; put it
# back after them. MOLTENTERM_PIN_<variable> is the folder, "-" to unset the variable (the default account), or "?" and
# the agent's name when the account is not set up on this computer. One line says what was replaced, once per terminal.
_moltenterm_accounts() {
  # Every expansion has a default: the developer's startup files may have set nounset.
  [ -n "${MOLTENTERM_PINNED:-}" ] || return 0
  local v pin val cur
  for v in ${=MOLTENTERM_PINNED}; do
    # The name is expanded indirectly below: only a variable name gets that far.
    case $v in ''|[0-9]*|*[!A-Za-z0-9_]*) continue ;; esac
    pin="MOLTENTERM_PIN_$v"
    val="${(P)pin:-}"
    [ -n "$val" ] || continue
    cur="${(P)v:-}"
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
_moltenterm_account_say() {
  case " ${_MOLTENTERM_ACCOUNT_SAID:-} " in
    *" $1 "*) return 0 ;;
  esac
  typeset -g _MOLTENTERM_ACCOUNT_SAID="${_MOLTENTERM_ACCOUNT_SAID:-} $1"
  printf 'MoltenTerm: %s\n' "$2" >&2
}
_moltenterm_accounts
# (#2702) A login shell runs it once more after ~/.zlogin, which unsets it then; any other shell keeps none of it.
if [[ ! -o login ]]; then
  unset -f _moltenterm_accounts _moltenterm_account_say
fi

if [[ -n ${_comps+x} ]]; then
  source <(wsh completion zsh)
fi

# fix history (macos)
if [[ "$HISTFILE" == "$WAVETERM_ZDOTDIR/.zsh_history" ]]; then
  HISTFILE="$HOME/.zsh_history"
fi

typeset -g _WAVETERM_SI_FIRSTPRECMD=1

# shell integration
_waveterm_si_blocked() {
  [[ -n "$TMUX" || -n "$STY" || "$TERM" == tmux* || "$TERM" == screen* ]]
}

_waveterm_si_urlencode() {
  if (( $+functions[omz_urlencode] )); then
    omz_urlencode "$1"
  else
    local s="$1"
    # Escape % first
    s=${s//\%/%25}
    # Common reserved characters in file paths
    s=${s//\ /%20}
    s=${s//\#/%23}
    s=${s//\?/%3F}
    s=${s//\&/%26}
    s=${s//\;/%3B}
    s=${s//\+/%2B}
    printf '%s' "$s"
  fi
}

_waveterm_si_compmode() {
  # fzf-based completion wins
  if typeset -f _fzf_tab_complete >/dev/null 2>&1 || typeset -f _fzf_complete >/dev/null 2>&1; then
    echo "fzf"
    return
  fi

  # Check zstyle menu setting
  local _menuval
  if zstyle -s ':completion:*' menu _menuval 2>/dev/null; then
    if [[ "$_menuval" == *select* ]]; then
      echo "menu-select"
    else
      echo "menu"
    fi
    return
  fi

  echo "standard"
}

_waveterm_si_osc7() {
  _waveterm_si_blocked && return
  local encoded_pwd=$(_waveterm_si_urlencode "$PWD")
  printf '\033]7;file://localhost%s\007' "$encoded_pwd"  # OSC 7 - current directory
}

_waveterm_si_precmd() {
  local _waveterm_si_status=$?
  _waveterm_si_blocked && return
  # D;status for previous command (skip before first prompt)
  if (( !_WAVETERM_SI_FIRSTPRECMD )); then
    printf '\033]16162;D;{"exitcode":%d}\007' "$_waveterm_si_status"
  else
    local uname_info=$(uname -smr 2>/dev/null)
    local omz=false
    local comp=$(_waveterm_si_compmode)
    [[ -n "$ZSH" && -r "$ZSH/oh-my-zsh.sh" ]] && omz=true
    printf '\033]16162;M;{"shell":"zsh","shellversion":"%s","uname":"%s","integration":true,"omz":%s,"comp":"%s"}\007' "$ZSH_VERSION" "$uname_info" "$omz" "$comp"
    # OSC 7 only sent on first prompt - chpwd hook handles directory changes
    _waveterm_si_osc7
  fi
  printf '\033]16162;A\007'
  _WAVETERM_SI_FIRSTPRECMD=0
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

typeset -g WAVETERM_SI_INPUTEMPTY=1

_waveterm_si_inputempty() {
  _waveterm_si_blocked && return
  
  local current_empty=1
  if [[ -n "$BUFFER" ]]; then
    current_empty=0
  fi
  
  if (( current_empty != WAVETERM_SI_INPUTEMPTY )); then
    WAVETERM_SI_INPUTEMPTY=$current_empty
    if (( current_empty )); then
      printf '\033]16162;I;{"inputempty":true}\007'
    else
      printf '\033]16162;I;{"inputempty":false}\007'
    fi
  fi
}

autoload -Uz add-zle-hook-widget 2>/dev/null
if (( $+functions[add-zle-hook-widget] )); then
  add-zle-hook-widget zle-line-init _waveterm_si_inputempty
  add-zle-hook-widget zle-line-pre-redraw _waveterm_si_inputempty
fi

autoload -U add-zsh-hook
add-zsh-hook precmd  _waveterm_si_precmd
add-zsh-hook preexec _waveterm_si_preexec
add-zsh-hook chpwd   _waveterm_si_osc7

# MOLTENTERM-PATCH (#366): re-apply MoltenTerm's managed environment before each prompt and each command, from a file
# every MoltenTerm start rewrites, so a shell left open across an update catches up (DS-SHELL-074)
_moltenterm_refresh() {
  local _moltenterm_status=$?
  local _moltenterm_rdir _moltenterm_rmiss _moltenterm_rrest
  [ -r {{.MOLTENREFRESH}} ] && source {{.MOLTENREFRESH}}
  return $_moltenterm_status
}
add-zsh-hook precmd  _moltenterm_refresh
# a preexec hook's status is never the command's: bash-preexec skips the command when it is not 0 (extdebug)
_moltenterm_refresh_preexec() {
  _moltenterm_refresh
  return 0
}
add-zsh-hook preexec _moltenterm_refresh_preexec