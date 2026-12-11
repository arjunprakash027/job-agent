# CLAUDE.md

See `AGENTS.md` for the full workflow summary, capability mapping, and security/privacy rules.

In Claude Code:
- Run `/start`, `/apply`, and `/sync` as slash skills.
- Use the Claude Gmail connector (read-only) for Gmail access, unless `config.md` sets `mail_source: fixture:<path>`.
- Use `ego-browser` for reading job pages and submitting ATS forms (restricted to the job's ATS domain and sign-in popup).
- Never run `claude` in `-p` / `--print` mode.
