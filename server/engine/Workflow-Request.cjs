function promisesThreeWorkers(content) {
  if (typeof content !== 'string') return false;
  return /\b(?:dispatch|launch|start|run|use)\s+(?:(?:all|the|these)\s+){0,2}(?:3|three)\s+(?:gpu(?:s| workers?| nodes?)?|workers?|nodes?|agents?|machines?)\b/i.test(content);
}

function swarmRequest(content, { mode, delegation = true, previousAssistant, previousRequest } = {}) {
  if (typeof content !== 'string') return null;
  const original = content.trim();
  const command = original.match(/^\/swarm(?:\s+([\s\S]+))?$/i);
  if (mode === 'swarm' || command) return { prompt: (command ? command[1] || '' : original).trim(), requireThree: true };
  if (!delegation) return null;
  if (/^(?:proceed|continue|resume|go ahead|do it|yes)(?:\s+(?:with\s+(?:that|it|the plan)|now))?(?:[.!]| please)*$/i.test(original) && promisesThreeWorkers(previousAssistant)) {
    return {
      requireThree: true,
      prompt: [
        'Continue the current project plan from the files already on disk.',
        previousRequest ? 'Previous request: ' + previousRequest.slice(0, 1600) : '',
        'Previous plan from chat: ' + previousAssistant.slice(0, 3000),
        'Assign independent work to Main, Dell, and Laptop, then verify the combined result.',
      ].filter(Boolean).join('\n\n'),
    };
  }

  const instruction = original.replace(/```[\s\S]*?```/g, '').replace(/^>.*$/gm, '').trim();
  const asksQuestion = /^(?:can|could|would|should|how|what|why|when|where|do|does|did|is|are|will|which)\b/i.test(instruction);
  if (asksQuestion && !/^(?:can|could|would) (?:you|we) (?:please )?(?:use|run|dispatch|delegate|split)\b/i.test(instruction)) return null;
  if (/^(?:explain|describe|tell me (?:how|why|whether)|help me understand|compare|show me (?:how|whether))\b/i.test(instruction)) return null;
  // Only treat negation as blocking when it actually negates cluster/swarm/multi-GPU delegation (not e.g. "don't run E2E yet")
  if (/\b(?:do not|don't|never|without)\s+(?:want you to\s+)?(?:use|run|dispatch|delegate|start)\s+(?:(?:a|the|all)\s+)?(?:(?:3|three)[- ]?(?:gpu|node|worker)s?|swarm|cluster|main\b[\s\S]{0,40}\bdell\b)/i.test(instruction)) return null;

  const namedNodes = /\b(?:use|dispatch|assign|split|run (?:this )?on|delegate to)\s+(?:the\s+)?(?:main|dell|laptop)\b/i.test(instruction) &&
    ['main', 'dell', 'laptop'].every(node => new RegExp(`\\b${node}\\b`, 'i').test(instruction));
  const cluster = /\b(?:run|start|launch|dispatch)\s+(?:(?:this|it|the|a|as|using|on|across)\s+)*(?:3[- ]gpu\s+(?:swarm|cluster)|swarm)\b/i.test(instruction) ||
    /\b(?:use|dispatch|split(?:\s+\w+)?\s+across|run (?:this )?(?:on|across)|delegate to)\s+(?:all\s+|the\s+)?(?:three|3)\s+(?:gpu(?:s| nodes)?|nodes|machines|workers)\b/i.test(instruction);
  const repairLoop = /\b(?:fix|repair|resolve)\b/i.test(instruction) &&
    /\b(?:keep (?:repairing|fixing|rechecking)|repeat)\b[\s\S]{0,100}\buntil\b[\s\S]{0,50}\b(?:verification|checks|tests)\b[\s\S]{0,30}\bpass(?:es)?\b/i.test(instruction);
  return namedNodes || cluster || repairLoop ? { prompt: original, requireThree: namedNodes || cluster } : null;
}

module.exports = { promisesThreeWorkers, swarmRequest };
