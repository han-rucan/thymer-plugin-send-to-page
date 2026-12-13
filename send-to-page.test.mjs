// Tests for the pure logic in plugin.js. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./plugin.js', import.meta.url), 'utf8');
const { selectionRoots, lastTopLevel, destinationChoices } = new Function(
	'AppPlugin',
	`${src}\nreturn { selectionRoots, lastTopLevel, destinationChoices };`,
)(class {});

test('selectionRoots drops lines whose parent is also selected', () => {
	const entries = [
		{ guid: 'A', ancestors: [] },
		{ guid: 'A1', ancestors: ['A'] },
		{ guid: 'A1x', ancestors: ['A1', 'A'] },
		{ guid: 'B', ancestors: [] },
		{ guid: 'C1', ancestors: ['C'] },
	];
	assert.deepEqual(selectionRoots(entries), ['A', 'B', 'C1']);
});

test('selectionRoots keeps a single line', () => {
	assert.deepEqual(selectionRoots([{ guid: 'X', ancestors: ['P'] }]), ['X']);
});

test('lastTopLevel finds the last top-level line, skipping children', () => {
	const items = [
		{ guid: '1', parent_guid: 'R' },
		{ guid: '2', parent_guid: 'R' },
		{ guid: '1a', parent_guid: '1' },
		{ guid: '2a', parent_guid: '2' },
	];
	assert.equal(lastTopLevel(items, 'R').guid, '2');
	assert.equal(lastTopLevel([], 'R'), null);
});

test('destinationChoices excludes current page and unnamed ones, sorts, labels with collection', () => {
	const recs = [
		{ guid: 'g1', name: 'Zeta', collection: 'Notes' },
		{ guid: 'cur', name: 'Current', collection: 'Notes' },
		{ guid: 'g2', name: 'alpha', collection: 'Lab' },
		{ guid: 'g3', name: '  ', collection: 'Notes' },
		{ guid: 'g2', name: 'alpha', collection: 'Lab' },
	];
	assert.deepEqual(destinationChoices(recs, 'cur'), [
		{ guid: 'g2', label: 'alpha · Lab' },
		{ guid: 'g1', label: 'Zeta · Notes' },
	]);
});
