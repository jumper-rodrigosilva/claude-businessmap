# claude-businessmap

A Claude Code plugin that cuts the token usage of the Businessmap MCP server. Without it, any change, even moving a card, returns the whole card to the conversation. With it, the description stays in a file on your computer and only what is needed enters the conversation.

Works on Windows, Mac and Linux. No Python or Node required.

## Why it exists
The Businessmap MCP server always returns the full card, including its HTML description, even when only the column changed. That text enters the conversation and is read again with every message that follows: it uses tokens and fills the context sooner.

We measured a real task, in characters, with the first version of this solution (a local hook with the same logic):

| Use | Times | Without | With | Savings |
|---|---|---|---|---|
| Reading the whole card | 5 | 45,288 | 13,623 | 70% |
| Editing the description | 2 | 41,401 | 9,174 | 78% |
| Moving the card | 1 | 11,511 | 334 | 97% |

The "With" column already includes opening and changing the saved file. If you read a card only once, you save less (28% in one test); if you edit and move many cards, you save more. `/businessmap` shows your own numbers.

## Requirements
- An up-to-date Claude Code (tested from 2.1.333 onwards).
- The Businessmap MCP server connected with **your own** login. The connection name does not matter. If you do not have it yet:
  1. In a terminal: `claude mcp add --transport http businessmap https://<company>.businessmap.io/baiApi/v1/mcp`
  2. In Businessmap: **My Account > AI > Connect an AI app**.
  3. Right after that, in Claude Code: run `/mcp` and log in.

## Install
In a terminal, with Claude Code open:
```
/plugin marketplace add jumper-rodrigosilva/claude-businessmap
/plugin install businessmap@claude-businessmap
```
Then run `/businessmap`: it tells you whether the connection was found, where the cards are saved and how much you have saved so far.

## What changes in daily use
Nothing: ask to read, edit or move cards as usual.
- **Reading:** the description goes to `.businessmap/`, in the project folder, and Claude opens the file only if it needs to.
- **Editing:** Claude changes the file and sends it. The response contains only what changed.
- **Moving and other changes:** the response contains only the main fields.

## The files
The `.businessmap/` folder is created on first use and is kept out of git from the start. Each card has its own folder:

| File | What it is |
|---|---|
| `<id>/card.txt` | The description as plain text, to read |
| `<id>/card.html` | The description to edit and send |
| `<id>/base.html` | The description as it is in Businessmap |
| `<id>/previous.html` | An unsent draft that was set aside, if there is one |

On every read, the plugin deletes the copies of cards that have been idle for more than 7 days. The `keepDays` plugin option sets this limit.

## Safeguards
- A card must have been read less than 1 hour ago to be edited through the file. This avoids overwriting someone else's change.
- Reading or moving a card leaves an unsent draft in place. If the description changed in Businessmap in the meantime, the draft goes to `<id>/previous.html`.
- If the plugin fails during a read, the original Businessmap response goes through untouched.

## Development
```
claude plugin validate plugins/businessmap
claude plugin test plugins/businessmap
claude --plugin-dir plugins/businessmap
```
For every new version, raise `version` in `plugins/businessmap/.claude-plugin/plugin.json`.
