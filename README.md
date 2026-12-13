# Send to page — global plugin for Thymer

Adds two commands to the Command Palette (Ctrl/Cmd+P):

- **Send to page…**: moves the line under the cursor, or every selected line, to the bottom of another page. Pick the page from a searchable list (`Page name · Collection`). Children move with their parent.
- **Send to page: Undo**: puts the last batch of moved lines back where they were (up to 20 batches, until Thymer reloads).

## Installation from URL

As a workspace administrator: **Plugins → Add plugin → Install from URL** and paste:

```
https://github.com/han-rucan/thymer-plugin-send-to-page
```

## Manual installation

1. In Thymer: Command Palette → **Plugins** → **Add Plugin** → **Create a Plugin** (global plugin).
2. In **Custom Code**, delete the whole template and paste `plugin.js` in its place. Paste `plugin.json` into **Configuration** and choose **Preview → Save**.

## Tests

```bash
node --test
```

They cover the pure logic (which selected lines to move, where the bottom of a page is, the destination list). Reading the selection depends on Thymer's DOM, because the SDK has no API for it: test it in the app.

## License

MIT, see [LICENSE](LICENSE).
