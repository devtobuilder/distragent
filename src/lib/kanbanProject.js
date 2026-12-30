// src/lib/kanbanProject.js — Project-relative filtering for Kanban cards.

export function normalizeProjectPath(value) {
  return String(value || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

export function cardMatchesProject(card, projectPath) {
  const target = normalizeProjectPath(projectPath);
  if (!target) return true;
  const cardPath = normalizeProjectPath(card?.cwd);
  if (!cardPath) return false;
  return cardPath === target;
}

export function filterCardsForProject(cards, projectPath) {
  const list = Array.isArray(cards) ? cards : [];
  const target = normalizeProjectPath(projectPath);
  if (!target) return list;
  return list.filter((card) => cardMatchesProject(card, target));
}
