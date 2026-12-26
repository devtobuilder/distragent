// Vision-Tool.cjs — 100% Local Computer Vision QA via llama-server --mmproj (Laptop :18082 or Router :18000)
// Encodes local PNG/JPEG/WebP screenshots as base64 data URLs and queries the local VLM
// for structured UI / 3D rendering / visual defect inspection.
//
// CLI usage:
//   node Vision-Tool.cjs <imagePath> ["Question or checklist..."]

const fs = require('node:fs');
const path = require('node:path');

function mimeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

async function resolveVisionEndpoint() {
  // Prefer Unified Router (:18000) if running, else direct Laptop (:18082)
  for (const cand of [
    { url: 'http://127.0.0.1:18000/v1/chat/completions', health: 'http://127.0.0.1:18000/health', model: 'workbench-vision' },
    { url: 'http://127.0.0.1:18082/v1/chat/completions', health: 'http://127.0.0.1:18082/health', model: 'workbench-research' },
  ]) {
    try {
      const h = await fetch(cand.health, { signal: AbortSignal.timeout(1200) });
      if (h.ok) return cand;
    } catch {}
  }
  throw new Error('Local Vision endpoint unavailable (checked Router :18000 and Laptop :18082).');
}

async function visionInspect({ imagePath, prompt, jsonMode = false, maxTokens = 700, cwd = process.cwd() }) {
  const fullPath = path.isAbsolute(imagePath) ? imagePath : path.resolve(cwd, imagePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Image file not found: ${fullPath}`);
  }
  const bytes = fs.readFileSync(fullPath);
  const dataUrl = `data:${mimeFor(fullPath)};base64,${bytes.toString('base64')}`;
  const ep = await resolveVisionEndpoint();

  const sys = jsonMode
    ? 'You are a precise local computer-vision QA inspector. Return ONLY valid JSON: {"pass": boolean, "summary": string, "defects": [{"area": string, "issue": string, "severity": "high"|"medium"|"low"}]}. Be honest and report only what is actually visible in the image.'
    : 'You are a concise local computer-vision inspector. Describe clearly what is visible in the image and list any visual defects (clipping, overlap, blank/black regions, unreadable text, layout issues).';

  const body = {
    model: ep.model,
    messages: [
      { role: 'system', content: sys },
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: dataUrl } },
          { type: 'text', text: prompt || 'Inspect this screenshot carefully. Summarize what is visible and list any visual bugs, overlaps, clipping, or rendering defects.' },
        ],
      },
    ],
    temperature: 0.15,
    max_tokens: maxTokens,
    chat_template_kwargs: { enable_thinking: false },
  };

  const t0 = Date.now();
  const res = await fetch(ep.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Vision HTTP ${res.status}: ${txt.slice(0, 400)}`);
  }
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content?.trim() || '';
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  return { text, sec, endpoint: ep.url, imagePath: fullPath };
}

const VISION_TOOL_SCHEMA = {
  type: 'function',
  function: {
    name: 'vision_inspect',
    description: 'Send a local PNG/JPG screenshot to the local Vision GPU (Qwen3.5-4B VLM) to inspect UI layout, 3D rendering, overlaps, clipping, or visual bugs.',
    parameters: {
      type: 'object',
      properties: {
        imagePath: { type: 'string', description: 'Path to local image file (e.g. from browser_screenshot)' },
        prompt: { type: 'string', description: 'What to check or inspect in the image' },
        jsonMode: { type: 'boolean', description: 'If true, return structured JSON defect report' },
      },
      required: ['imagePath'],
    },
  },
};

module.exports = { visionInspect, VISION_TOOL_SCHEMA };

if (require.main === module) {
  const img = process.argv[2];
  const prompt = process.argv.slice(3).join(' ').trim();
  if (!img) {
    console.log('Usage: node Vision-Tool.cjs <image.png> ["Question or checklist"]');
    process.exit(1);
  }
  visionInspect({ imagePath: img, prompt }).then((r) => {
    console.log(`[VISION ${r.sec}s via ${r.endpoint}]\n${r.text}`);
  }).catch((e) => {
    console.error('VISION ERROR:', e.message);
    process.exit(1);
  });
}
