/**
 * Send to page — global Thymer plugin.
 *
 * Adds two Command Palette commands:
 *   - "Send to page…"        → moves the line under the caret, or every selected
 *                              line, to the bottom of another page chosen from a
 *                              searchable list. Children move with their parent.
 *   - "Send to page: Undo"   → puts the last batch of moved lines back where they were.
 *
 * The SDK has no API for the editor selection, so the selection is read from the
 * DOM: Thymer draws it as `.text-selection-self .text-selection` rectangles (and
 * sometimes as a native selection), the caret line carries `.listitem-with-caret`,
 * and every line is a `.listitem[data-guid]`. Opening the Command Palette moves
 * focus away from the editor, so the last selection seen in the editor is
 * remembered and used when the live one is gone.
 *
 * Paste this file into Custom Code as-is (no `export`, no build step needed).
 */

const LISTITEM_SELECTOR = '.listitem[data-guid]';
const CARET_LINE_SELECTOR = '.listitem.listitem-with-caret[data-guid]';
const SELECTION_HIGHLIGHT_SELECTOR = '.text-selection-self .text-selection';
const STASH_MAX_AGE_MS = 5 * 60 * 1000;
const UNDO_LIMIT = 20;

// ---------------------------------------------------------------------------
// Pure logic (no DOM, no Thymer API) — covered by send-to-page.test.mjs
// ---------------------------------------------------------------------------

/**
 * Keep only the selected lines whose ancestors are not selected too: moving a
 * line already moves its children. Order is preserved.
 * @param {{guid: string, ancestors: string[]}[]} entries  in document order
 * @returns {string[]}
 */
function selectionRoots(entries) {
	const selected = new Set(entries.map((e) => e.guid));
	return entries.filter((e) => !e.ancestors.some((a) => selected.has(a))).map((e) => e.guid);
}

/**
 * The last top-level line of a record, given its flat line list in document
 * order (as returned by record.getLineItems()). null if the record is empty.
 * @template {{guid: string, parent_guid: string|null}} T
 * @param {T[]} items
 * @param {string} recordGuid
 * @returns {T|null}
 */
function lastTopLevel(items, recordGuid) {
	let last = null;
	for (const it of items) if (it.parent_guid === recordGuid) last = it;
	return last;
}

/**
 * Destination choices: every page except the current one, sorted by name,
 * labelled with its collection so same-named pages can be told apart.
 * @param {{guid: string, name: string, collection: string}[]} records
 * @param {string|null} currentGuid
 * @returns {{guid: string, label: string}[]}
 */
function destinationChoices(records, currentGuid) {
	const seen = new Set();
	return records
		.filter((r) => r.guid !== currentGuid && r.name && r.name.trim() && !seen.has(r.guid) && seen.add(r.guid))
		.sort((a, b) => a.name.localeCompare(b.name) || a.collection.localeCompare(b.collection))
		.map((r) => ({ guid: r.guid, label: r.collection ? `${r.name} · ${r.collection}` : r.name }));
}

// ---------------------------------------------------------------------------
// DOM helpers: which lines are selected (or hold the caret) in the editor
// ---------------------------------------------------------------------------

/** @param {Node|null} node */
function closestLine(node) {
	const el = node && (node.nodeType === Node.ELEMENT_NODE ? /** @type {Element} */ (node) : node.parentElement);
	return el ? el.closest(LISTITEM_SELECTOR) : null;
}

/**
 * Text nodes that belong to this line itself (not to nested child lines).
 * @param {Element} li
 * @returns {Text[]}
 */
function ownTextNodes(li) {
	/** @type {Text[]} */
	const nodes = [];
	const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		const parent = n.parentElement;
		if (parent && parent.closest(LISTITEM_SELECTOR) === li) nodes.push(/** @type {Text} */ (n));
	}
	return nodes;
}

/**
 * GUIDs of the lines covered by Thymer's own selection rectangles.
 * @param {Element} root
 * @returns {Set<string>}
 */
function guidsFromHighlights(root) {
	const guids = new Set();
	const highlights = Array.from(root.querySelectorAll(SELECTION_HIGHLIGHT_SELECTOR));
	if (!highlights.length) return guids;
	const lines = Array.from(root.querySelectorAll(LISTITEM_SELECTOR)).map((li) => ({ li, rect: li.getBoundingClientRect() }));
	for (const h of highlights) {
		const r = h.getBoundingClientRect();
		if (r.height < 1) continue;
		const y = r.top + r.height / 2;
		// Innermost line containing the rectangle's middle: nested lines come after their parent.
		let hit = null;
		for (const { li, rect } of lines) if (rect.height > 0 && y >= rect.top && y <= rect.bottom) hit = li;
		const g = hit && hit.getAttribute('data-guid');
		if (g) guids.add(g);
	}
	return guids;
}

/**
 * GUIDs of the lines touched by a native (non-collapsed) selection.
 * @param {Element} root
 * @returns {Set<string>}
 */
function guidsFromNative(root) {
	const guids = new Set();
	const sel = window.getSelection();
	if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return guids;
	const range = sel.getRangeAt(0);
	for (const li of Array.from(root.querySelectorAll(LISTITEM_SELECTOR))) {
		// A parent line intersects when only its child is selected: require its own text to be touched.
		if (!ownTextNodes(li).some((t) => range.intersectsNode(t))) continue;
		const g = li.getAttribute('data-guid');
		if (g) guids.add(g);
	}
	return guids;
}

/**
 * The line holding the caret, if any.
 * @param {Element} root
 * @returns {string|null}
 */
function caretLineGuid(root) {
	const li =
		root.querySelector(CARET_LINE_SELECTOR) ||
		closestLine(window.getSelection()?.focusNode || null) ||
		closestLine(document.activeElement);
	return (li && li.getAttribute('data-guid')) || null;
}

/**
 * Sort GUIDs in the order their lines appear on screen.
 * @param {Element} root
 * @param {Iterable<string>} guids
 */
function inDocumentOrder(root, guids) {
	const wanted = new Set(guids);
	const out = [];
	for (const li of Array.from(root.querySelectorAll(LISTITEM_SELECTOR))) {
		const g = li.getAttribute('data-guid');
		if (g && wanted.has(g) && !out.includes(g)) out.push(g);
	}
	for (const g of wanted) if (!out.includes(g)) out.push(g);
	return out;
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

class Plugin extends AppPlugin {
	onLoad() {
		/** @type {{guids: string[], at: number}|null} */
		this.stash = null;
		/** @type {{label: string, moves: {item: any, parent: any, after: any}[]}[]} */
		this.undoStack = [];
		this.busy = false;
		/** @type {HTMLElement|null} */
		this.anchor = null;
		/** @type {any} */
		this.dropdown = null;

		this.ui.addCommandPaletteCommand({
			label: 'Send to page…',
			icon: 'file-arrow-right',
			onSelected: () => void this.startSend(),
		});
		this.ui.addCommandPaletteCommand({
			label: 'Send to page: Undo',
			icon: 'arrow-back-up',
			onSelected: () => void this.undo(),
		});

		// Remember the editor selection before the Command Palette takes focus.
		this.onEditorActivity = () => this.captureSelection();
		this.onEditorActivityLater = () => requestAnimationFrame(() => this.captureSelection());
		document.addEventListener('selectionchange', this.onEditorActivityLater, true);
		window.addEventListener('mouseup', this.onEditorActivityLater, true);
		window.addEventListener('keyup', this.onEditorActivityLater, true);
		window.addEventListener('keydown', this.onEditorActivity, true); // before Ctrl/Cmd+P opens the palette
	}

	onUnload() {
		document.removeEventListener('selectionchange', this.onEditorActivityLater, true);
		window.removeEventListener('mouseup', this.onEditorActivityLater, true);
		window.removeEventListener('keyup', this.onEditorActivityLater, true);
		window.removeEventListener('keydown', this.onEditorActivity, true);
		this.closePicker();
	}

	/** The element of the active panel, or the whole document as a fallback. */
	scanRoot() {
		const panel = this.ui.getActivePanel();
		return (panel && panel.getElement()) || document.body;
	}

	/** @returns {string[]} selected lines, or the caret line, in document order */
	readLiveSelection() {
		const root = this.scanRoot();
		let guids = guidsFromHighlights(root);
		if (!guids.size) guids = guidsFromNative(root);
		if (!guids.size) {
			const caret = caretLineGuid(root);
			if (caret) guids.add(caret);
		}
		return inDocumentOrder(root, guids);
	}

	captureSelection() {
		if (this.busy) return;
		try {
			// Only track while the editor has focus; the palette and our picker must not reset it.
			const inEditor = closestLine(document.activeElement) || closestLine(window.getSelection()?.focusNode || null);
			const guids = this.readLiveSelection();
			if (guids.length && (inEditor || guidsFromHighlights(this.scanRoot()).size)) {
				this.stash = { guids, at: Date.now() };
			}
		} catch (e) {
			// Never let selection tracking break typing in the editor.
		}
	}

	async startSend() {
		if (this.busy) return;
		const panel = this.ui.getActivePanel();
		const source = panel ? panel.getActiveRecord() : null;
		let guids = this.stash && Date.now() - this.stash.at < STASH_MAX_AGE_MS ? this.stash.guids : [];
		if (!guids.length) guids = this.readLiveSelection();
		if (!source || !guids.length) {
			this.toast('Nothing to send', 'Put the cursor on a line, or select some lines, first.');
			return;
		}

		const records = [];
		for (const col of await this.data.getAllCollections()) {
			const colName = col.getName();
			for (const r of await col.getAllRecords()) records.push({ guid: r.guid, name: r.getName(), collection: colName });
		}
		const choices = destinationChoices(records, source.guid);
		if (!choices.length) {
			this.toast('No pages', 'There is no other page to send to.');
			return;
		}

		this.closePicker();
		const anchor = document.createElement('div');
		anchor.style.cssText = 'position:fixed;top:18vh;left:50%;width:0;height:0;';
		document.body.appendChild(anchor);
		this.anchor = anchor;
		this.dropdown = this.ui.createDropdown({
			attachedTo: anchor,
			width: 460,
			inputPlaceholder: `Send ${guids.length} line${guids.length === 1 ? '' : 's'} to…`,
			options: choices.map((c) => ({
				label: c.label,
				icon: 'file-text',
				onSelected: () => {
					this.closePicker();
					void this.send(source, guids, c.guid, c.label);
				},
			})),
		});
	}

	closePicker() {
		try {
			if (this.dropdown) this.dropdown.destroy();
		} catch (e) {
			// already gone
		}
		this.dropdown = null;
		if (this.anchor) this.anchor.remove();
		this.anchor = null;
	}

	/**
	 * @param {any} source  record the lines come from
	 * @param {string[]} guids  selected lines, document order
	 * @param {string} destGuid
	 * @param {string} destLabel
	 */
	async send(source, guids, destGuid, destLabel) {
		this.busy = true;
		try {
			const dest = this.data.getRecord(destGuid);
			if (!dest) return this.toast('Page not found', destLabel);

			const entries = [];
			const items = new Map();
			for (const g of guids) {
				const item = await this.data.getLineItem(g);
				if (!item || item.getRecord().guid !== source.guid) continue;
				const { ancestors } = await item.getTreeContext();
				entries.push({ guid: g, ancestors: ancestors.map((a) => a.guid) });
				items.set(g, item);
			}
			const roots = selectionRoots(entries);
			if (!roots.length) return this.toast('Nothing to send', 'The selected lines were not found on this page.');

			// Record every original position before moving anything, so undo can rebuild the same order.
			const origins = new Map();
			for (const g of roots) {
				const item = items.get(g);
				const parent = await item.getParent();
				const siblings = parent.getChildren ? await parent.getChildren() : (await source.getLineItems(false)).filter((i) => i.parent_guid === source.guid);
				const idx = siblings.findIndex((s) => s.guid === g);
				origins.set(g, { parent, prev: idx > 0 ? siblings[idx - 1] : null });
			}

			let after = lastTopLevel(await dest.getLineItems(false), dest.guid);
			const moves = [];
			for (const g of roots) {
				const moved = await items.get(g).move(dest, after);
				if (!moved) continue;
				const o = origins.get(g);
				moves.push({ item: moved, parent: o.parent, after: o.prev });
				after = moved;
			}
			if (!moves.length) return this.toast('Move failed', `Could not send to ${destLabel}.`);

			this.undoStack.push({ label: destLabel, moves });
			if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
			this.stash = null;
			this.toast(`Sent to ${destLabel}`, `${moves.length} line${moves.length === 1 ? '' : 's'} moved. "Send to page: Undo" puts them back.`);
		} catch (e) {
			console.error('[send-to-page]', e);
			this.toast('Move failed', String((e && e.message) || e));
		} finally {
			this.busy = false;
		}
	}

	async undo() {
		const batch = this.undoStack.pop();
		if (!batch) return this.toast('Nothing to undo', 'No lines have been sent yet.');
		let restored = 0;
		// Same order as the move, so a line whose previous sibling was also sent finds it back in place.
		for (const m of batch.moves) {
			try {
				if (await m.item.move(m.parent, m.after)) restored++;
			} catch (e) {
				console.error('[send-to-page] undo', e);
			}
		}
		this.toast('Undo', `${restored} line${restored === 1 ? '' : 's'} put back from ${batch.label}.`);
	}

	/**
	 * @param {string} title
	 * @param {string} message
	 */
	toast(title, message) {
		this.ui.addToaster({ title, message, dismissible: true, autoDestroyTime: 3000 });
	}
}
