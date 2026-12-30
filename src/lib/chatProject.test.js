import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveChatProject, projectMediaPath, displayedOutcome } from './chatProject.js';

const projects = [
  { id: 'a', path: 'C:/Sites/portfolio' },
  { id: 'b', path: 'C:/Sites/portfolio-v2' },
];

test('chat owner controls the project even if restored project or request order differs', () => {
  const chat = { projectId: 'b' };
  assert.equal(resolveChatProject([], chat, 'a'), null);
  assert.equal(resolveChatProject(projects, chat, 'a'), projects[1]);
  assert.equal(resolveChatProject(projects, { projectId: 'a' }, 'b'), projects[0]);
  assert.equal(resolveChatProject(projects, { projectId: 'removed' }, 'a'), null);
  assert.equal(resolveChatProject(projects, {}, 'b'), projects[1]);
});

test('tool attachments stay relative to the linked project', () => {
  assert.equal(projectMediaPath('.\\screenshots\\preview.png'), 'screenshots/preview.png');
  for (const rel of ['../portfolio-v2/preview.png', 'images/../../file.png', '/file.png', 'D:\\file.png', 'https://example.com/file.png']) {
    assert.equal(projectMediaPath(rel), null);
  }
});

test('old capture receipts warn on failed image analysis and preserve server notes', () => {
  const message = {
    outcome: { state: 'Captured', failed: 1 },
    toolCalls: [{ name: 'browser_capture_page', ok: true }, { name: 'vision_inspect', ok: false }],
  };
  assert.equal(displayedOutcome(message).state, 'Partial');
  assert.match(displayedOutcome(message).note, /unverified/);
  assert.equal(message.outcome.state, 'Captured');
  message.toolCalls.push({ name: 'vision_inspect', ok: true });
  assert.equal(displayedOutcome(message), message.outcome);
  message.outcome = { state: 'Incomplete', note: 'Only page text was available.' };
  assert.equal(displayedOutcome(message), message.outcome);
});
