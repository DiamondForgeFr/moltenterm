# Source the original zlogin
[ -f ~/.zlogin ] && source ~/.zlogin

# MOLTENTERM-PATCH (#318): ~/.zlogin runs after ~/.zshrc in a login shell; keep the agent launchers first on PATH
if (( $+functions[_moltenterm_agentpath] )); then
  _moltenterm_agentpath
fi
# MOLTENTERM-PATCH (#2687): ~/.zlogin may export an agent's folder variable too; the terminal's account goes back
if (( $+functions[_moltenterm_accounts] )); then
  _moltenterm_accounts
  # (#2702) Its last use: the developer's shell keeps none of the helpers.
  unset -f _moltenterm_accounts _moltenterm_account_say
fi

# Unset ZDOTDIR only if it hasn't been modified
if [ "$ZDOTDIR" = "$WAVETERM_ZDOTDIR" ]; then
  unset ZDOTDIR
fi