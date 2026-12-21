# ai-chess-game

## Response style

- Be brief. No preamble, no recap of what I asked.
- Use bullet points, not paragraphs.
- Use simple English. Short words, short sentences. Explain like I am new to the topic.
- Give the reason for each answer or change, in one line.
- Be objective. State facts and trade-offs, not opinions or praise. Say plainly when something is a guess, is untested, or failed.
- Show code or a file path instead of describing it.
- One-line summary after a change, not a walkthrough.
- End with a `### Jargon` section: list every technical term used, one bullet each, with a plain-English meaning. Skip the section only if no jargon was used.

## Agent skills

### Issue tracker

Issues and specs live as markdown files under `.scratch/<feature>/` in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical roles, unchanged, recorded as a `Status:` line in each issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
