import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProjectPath, cardMatchesProject, filterCardsForProject } from './kanbanProject.js';

test('normalizeProjectPath normalizes slashes, trailing separators, and case', () => {
  assert.equal(normalizeProjectPath('C:\\Users\\pickl\\Distragent Projects\\crapicam\\'), 'c:/users/pickl/distragent projects/crapicam');
  assert.equal(normalizeProjectPath('c:/Users/pickl/Distragent Projects/crapicam'), 'c:/users/pickl/distragent projects/crapicam');
  assert.equal(normalizeProjectPath(''), '');
});

test('filterCardsForProject returns only cards matching the active project path', () => {
  const cards = [
    { id: '1', cwd: 'C:\\Users\\pickl\\Distragent Projects\\crapicam' },
    { id: '2', cwd: 'c:/users/pickl/distragent projects/crapicam/' },
    { id: '3', cwd: 'C:\\Users\\pickl\\racing-game' },
    { id: '4', cwd: '' },
  ];
  const filtered = filterCardsForProject(cards, 'C:\\Users\\pickl\\Distragent Projects\\crapicam');
  assert.deepEqual(filtered.map((c) => c.id), ['1', '2']);
  assert.equal(cardMatchesProject(cards[2], 'C:\\Users\\pickl\\Distragent Projects\\crapicam'), false);
});
