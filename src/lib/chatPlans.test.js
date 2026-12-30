import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getChatPlans, selectActiveChatPlan } from './chatPlans.js';

test('active plan selection stays in the chat and prefers its running milestone', () => {
  const cwd = 'C:/Projects/Portfolio';
  const chat = { id: 'current', messages: [{ planId: 'legacy-linked' }, { planId: 'other-chat' }] };
  const plans = [
    { id: 'other-chat', cwd, chatId: 'other', status: 'running' },
    { id: 'draft', cwd, chatId: 'current', status: 'ready' },
    { id: 'legacy-unlinked', cwd, status: 'running' },
    { id: 'legacy-linked', cwd, status: 'ready' },
    { id: 'running', cwd, chatId: 'current', milestones: [{ status: 'running' }] },
  ];
  const scoped = getChatPlans(plans, chat, 'c:\\Projects\\Portfolio');
  assert.deepEqual(scoped.map(plan => plan.id), ['draft', 'legacy-linked', 'running']);
  assert.equal(selectActiveChatPlan(scoped).id, 'running');
  assert.equal(selectActiveChatPlan(getChatPlans(plans, { id: 'fresh' }, cwd)), null);
});
