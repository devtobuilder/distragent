export function getChatPlans(plans, chat, cwd) {
  if (!chat?.id) return [];
  const linked = new Set((chat.messages || []).map(message => message.planId).filter(Boolean));
  const workspaceKey = value => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return plans.filter(plan =>
    (!cwd || workspaceKey(plan.cwd) === workspaceKey(cwd)) &&
    (plan.chatId ? plan.chatId === chat.id : linked.has(plan.id)));
}

export function selectActiveChatPlan(plans) {
  return plans.find(plan => plan.status === 'running' || plan.milestones?.some(m => m.status === 'running'))
    || plans.find(plan => plan.status !== 'completed')
    || null;
}
