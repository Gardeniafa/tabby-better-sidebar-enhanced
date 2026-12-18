# Optional remote Bash / Zsh prompt integration for Weave Sidebar.
# Source from an interactive shell. No commands are sent to the SSH channel.
__weave_report_cwd() {
    local previous_status=$? LC_ALL=C dir="$PWD"
    if [[ $dir == /* && $dir != *[[:cntrl:]]* ]]; then
        dir=${dir//\%/%25}
        dir=${dir// /%20}
        dir=${dir//\#/%23}
        dir=${dir//\?/%3F}
        printf '\033]7;file://%s\007' "$dir"
    fi
    return "$previous_status"
}

if [[ -n ${ZSH_VERSION-} ]]; then
    autoload -Uz add-zsh-hook
    add-zsh-hook precmd __weave_report_cwd
elif [[ -n ${BASH_VERSION-} ]]; then
    if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a '* ]]; then
        if [[ " ${PROMPT_COMMAND[*]} " != *" __weave_report_cwd "* ]]; then
            PROMPT_COMMAND+=(__weave_report_cwd)
        fi
    elif [[ ${PROMPT_COMMAND-} != *'__weave_report_cwd'* ]]; then
        PROMPT_COMMAND="__weave_report_cwd${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
    fi
fi
