import { formatTurnMarkdown } from '../extension/lib/capsule-engine.js';

const DEFAULT_MODELS = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  gemini: 'gemini-2.0-flash',
};

const DISTILL_SYSTEM_PROMPT = `You are a lossless conversation state compiler.
Given an earlier segment of an LLM conversation, produce a dense, accurate technical handoff brief covering ONLY:
1. Core Goal & User Intent
2. Concrete Decisions, Constraints & Rejected Approaches
3. Key Facts, Variable/API Names, Schemas & Configuration State
4. Unresolved Questions / Pending Work

Rules:
- Never invent or extrapolate details not present in the transcript.
- Preserve exact identifiers, numbers, commands, and file paths verbatim.
- Be concise and structured with bullet points.`;

/**
 * Optional BYOK LLM distillation for older turns.
 * @param {object} conversation
 * @param {object} settings
 * @param {number} [recentTurns]
 * @returns {Promise<string>}
 */
export async function distillOlderTurns(conversation, settings, recentTurns = 6) {
  const apiKey = String(settings?.apiKey || '').trim();
  if (!apiKey) {
    throw new Error('No API key configured in Companion Settings for AI distillation.');
  }

  const messages = conversation?.messages || [];
  const cutoff = Math.max(0, messages.length - recentTurns);
  const older = messages.slice(0, cutoff);

  if (older.length === 0) {
    return ''; // Entire conversation already fits in recent verbatim turns
  }

  const transcript = older.map(formatTurnMarkdown).join('\n\n').slice(0, 60000);
  const provider = (settings.llmProvider || 'openai').toLowerCase();
  const model = (settings.model || '').trim() || DEFAULT_MODELS[provider] || DEFAULT_MODELS.openai;

  if (provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1200,
        system: DISTILL_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: transcript }],
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Anthropic distillation error (${res.status}): ${errText.slice(0, 200)}`);
    }
    const data = await res.json();
    return data?.content?.[0]?.text?.trim() || '';
  }

  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: DISTILL_SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: transcript }] }],
        generationConfig: { maxOutputTokens: 1200, temperature: 0.2 },
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini distillation error (${res.status}): ${errText.slice(0, 200)}`);
    }
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
  }

  // Default: OpenAI-compatible chat completions
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 1200,
      messages: [
        { role: 'system', content: DISTILL_SYSTEM_PROMPT },
        { role: 'user', content: transcript },
      ],
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI distillation error (${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  return data?.choices?.[0]?.message?.content?.trim() || '';
}
