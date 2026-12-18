# Optional remote Fish prompt integration for Weave Sidebar.
function __weave_report_cwd --on-event fish_prompt
    set -l dir (string escape --style=url -- "$PWD" | string replace -ai '%2f' '/')
    printf '\033]7;file://%s\007' "$dir"
end
